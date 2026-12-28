// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IClankerV5Factory, IClankerV5FeeEscrow, IWETH} from "./IClankerV5.sol";
import {RepoVault} from "./RepoVault.sol";

/// @notice Launches one Clanker v5 coin per GitHub repo and holds its creator fees for the repo owner's account.
///
///         Trust model: `bot` is a server key. It is trusted to report who owns a repo and which address a GitHub
///         account asked to be paid at. What it cannot do is take money quickly: every address it sets waits out a
///         public delay, during which the owner (or the current payout wallet) can cancel it.
/// @dev    Accounts and repos are GitHub's permanent numeric ids, so a recycled username inherits nothing.
contract ClankRepoPad is Ownable2Step, ReentrancyGuard {
    uint32 internal constant ONE_PERCENT = 1_000_000; // Clanker v5 scale: 1e8 = 100%
    uint32 public constant TAX_RATE = 2 * ONE_PERCENT; // buys and sells
    uint32 public constant DEV_SHARE = 70 * ONE_PERCENT; // of the fee left after Clanker's cut
    uint32 public constant HOLDER_SHARE = 20 * ONE_PERCENT;
    uint32 public constant PLATFORM_SHARE = 10 * ONE_PERCENT;
    uint256 public constant MIN_DIVIDEND_HOLDING = 1_000_000e18; // 0.1% of supply

    uint64 public constant FIRST_PAYOUT_DELAY = 1 days;
    uint64 public constant CHANGE_PAYOUT_DELAY = 3 days;

    struct LaunchInput {
        uint64 repoId;
        uint64 accountId; // the GitHub account that owns the repo
        string repo; // "owner/name" at launch time
        string tokenName;
        string symbol;
        string contractURI;
        bytes32 salt;
        uint64 configVersion;
        uint64 deadline;
    }

    struct Coin {
        uint64 repoId;
        uint64 accountId;
        uint64 launchedAt;
        address token;
        address vault;
        string repo;
    }

    struct Payout {
        address current;
        address pending;
        uint64 readyAt; // when `pending` takes effect
    }

    IClankerV5Factory public immutable factory;
    IClankerV5FeeEscrow public immutable escrow;
    IWETH public immutable weth;
    address public immutable treasury;
    address public immutable vaultImplementation;

    address public bot;
    uint32 public dailyLimit;
    mapping(uint256 day => uint256) public launchesOn;

    Coin[] internal _coins;
    mapping(uint64 repoId => uint256) internal _indexPlusOne;
    mapping(uint64 accountId => Payout) internal _payouts;

    event Launched(uint64 indexed repoId, uint64 indexed accountId, address indexed token, address vault, string repo);
    event PayoutRequested(uint64 indexed accountId, address indexed to, uint64 readyAt);
    event PayoutCancelled(uint64 indexed accountId, address indexed to);
    event PayoutChanged(uint64 indexed accountId, address indexed to);
    event Paid(uint64 indexed repoId, uint64 indexed accountId, address indexed to, uint256 amount);
    event BotChanged(address bot);
    event DailyLimitChanged(uint32 limit);

    error NotBot();
    error NotAllowed();
    error AlreadyLaunched();
    error UnknownRepo();
    error BadId();
    error BadAddress();
    error DailyLimitReached();
    error NothingPending();
    error NoPayoutAddress();
    error WrongLaunchFee();

    modifier onlyBot() {
        if (msg.sender != bot) revert NotBot();
        _;
    }

    constructor(
        address owner_,
        address bot_,
        IClankerV5Factory factory_,
        IClankerV5FeeEscrow escrow_,
        IWETH weth_,
        address treasury_,
        uint32 dailyLimit_
    ) Ownable(owner_) {
        if (treasury_ == address(0)) revert BadAddress();
        factory = factory_;
        escrow = escrow_;
        weth = weth_;
        treasury = treasury_;
        vaultImplementation = address(new RepoVault());
        // the implementation itself is never used; claim it so nobody else can
        RepoVault(payable(vaultImplementation)).initialize(escrow_, weth_);
        bot = bot_;
        dailyLimit = dailyLimit_;
        emit BotChanged(bot_);
        emit DailyLimitChanged(dailyLimit_);
    }

    // ------------------------------------------------------------------ launch

    function launch(LaunchInput calldata input) external payable onlyBot nonReentrant returns (address token) {
        if (input.repoId == 0 || input.accountId == 0) revert BadId();
        if (_indexPlusOne[input.repoId] != 0) revert AlreadyLaunched();
        if (msg.value != factory.nativeLaunchFee()) revert WrongLaunchFee();
        uint256 day = block.timestamp / 1 days;
        if (launchesOn[day] >= dailyLimit) revert DailyLimitReached();
        ++launchesOn[day];

        address vault = Clones.cloneDeterministic(vaultImplementation, bytes32(uint256(input.repoId)));
        RepoVault(payable(vault)).initialize(escrow, weth);
        (token,) = factory.createLaunch{value: msg.value}(_params(input, vault));

        _coins.push(Coin(input.repoId, input.accountId, uint64(block.timestamp), token, vault, input.repo));
        _indexPlusOne[input.repoId] = _coins.length;
        emit Launched(input.repoId, input.accountId, token, vault, input.repo);
    }

    /// @notice The exact params {launch} sends to Clanker. Clanker only accepts token addresses with its own
    ///         suffix, so the bot mines `salt` against these.
    function previewLaunchParams(LaunchInput calldata input)
        external
        view
        returns (IClankerV5Factory.LaunchParams memory)
    {
        return _params(input, vaultOf(input.repoId));
    }

    function vaultOf(uint64 repoId) public view returns (address) {
        return Clones.predictDeterministicAddress(vaultImplementation, bytes32(uint256(repoId)));
    }

    function _params(LaunchInput calldata input, address vault)
        internal
        view
        returns (IClankerV5Factory.LaunchParams memory p)
    {
        p.creator = vault;
        p.feeSlots = new IClankerV5Factory.FeeSlot[](0);
        p.tokenName = input.tokenName;
        p.tokenSymbol = input.symbol;
        p.tokenContractURI = input.contractURI;
        p.creatorSalt = input.salt;
        p.quoteToken = address(0); // ETH pair
        p.expectedConfigVersion = input.configVersion;
        p.deadline = input.deadline;
        p.metadataEditable = false; // the name and ticker can never change
        p.metadataKeys = new string[](1);
        p.metadataValues = new string[](1);
        p.metadataKeys[0] = "github";
        p.metadataValues[0] = string.concat("https://github.com/", input.repo);
        p.taxConfiguration = IClankerV5Factory.TaxConfiguration({
            buyTaxRate: TAX_RATE,
            sellTaxRate: TAX_RATE,
            creatorAllocationShare: DEV_SHARE,
            burnAllocationShare: 0,
            dividendAllocationShare: HOLDER_SHARE,
            integratorAllocationShare: PLATFORM_SHARE,
            minimumDividendHolding: MIN_DIVIDEND_HOLDING
        });
        p.creatorFeeRecipient = vault;
        p.integratorFeeRecipient = treasury;
        p.antiSnipeEnabled = true;
    }

    // ------------------------------------------------------------------ payouts

    /// @notice Records the address a GitHub account asked to be paid at. A new request replaces a waiting one and
    ///         restarts the clock.
    function requestPayout(uint64 accountId, address to) external onlyBot {
        if (accountId == 0) revert BadId();
        if (to == address(0)) revert BadAddress();
        Payout storage p = _payouts[accountId];
        _settle(accountId, p);
        p.pending = to;
        p.readyAt = uint64(block.timestamp) + (p.current == address(0) ? FIRST_PAYOUT_DELAY : CHANGE_PAYOUT_DELAY);
        emit PayoutRequested(accountId, to, p.readyAt);
    }

    /// @notice Stops a waiting address. For the owner (a compromised bot) and the current payout wallet (a
    ///         compromised GitHub account).
    function cancelPayout(uint64 accountId) external {
        Payout storage p = _payouts[accountId];
        _settle(accountId, p);
        if (msg.sender != owner() && msg.sender != p.current) revert NotAllowed();
        address was = p.pending;
        if (was == address(0)) revert NothingPending();
        p.pending = address(0);
        p.readyAt = 0;
        emit PayoutCancelled(accountId, was);
    }

    /// @notice The current payout wallet can hand over to another wallet at once.
    function movePayout(uint64 accountId, address to) external {
        if (to == address(0)) revert BadAddress();
        Payout storage p = _payouts[accountId];
        _settle(accountId, p);
        if (msg.sender != p.current) revert NotAllowed();
        p.current = to;
        p.pending = address(0);
        p.readyAt = 0;
        emit PayoutChanged(accountId, to);
    }

    /// @notice Sends a coin's fees to its account's payout wallet. Anyone can call it.
    function pay(uint64 repoId) external nonReentrant returns (uint256 amount) {
        Coin storage c = _coin(repoId);
        Payout storage p = _payouts[c.accountId];
        _settle(c.accountId, p);
        address to = p.current;
        if (to == address(0)) revert NoPayoutAddress();
        amount = RepoVault(payable(c.vault)).release(to);
        emit Paid(repoId, c.accountId, to, amount);
    }

    /// @dev Turns a waiting address whose delay is over into the current one.
    function _settle(uint64 accountId, Payout storage p) internal {
        if (p.pending != address(0) && block.timestamp >= p.readyAt) {
            p.current = p.pending;
            p.pending = address(0);
            p.readyAt = 0;
            emit PayoutChanged(accountId, p.current);
        }
    }

    // ------------------------------------------------------------------ admin

    function setBot(address bot_) external onlyOwner {
        bot = bot_;
        emit BotChanged(bot_);
    }

    /// @notice 0 stops all launches.
    function setDailyLimit(uint32 limit) external onlyOwner {
        dailyLimit = limit;
        emit DailyLimitChanged(limit);
    }

    /// @dev Without an owner, a stolen bot key could never be replaced.
    function renounceOwnership() public pure override {
        revert NotAllowed();
    }

    // ------------------------------------------------------------------ views

    function payoutOf(uint64 accountId) external view returns (address current, address pending, uint64 readyAt) {
        Payout storage p = _payouts[accountId];
        if (p.pending != address(0) && block.timestamp >= p.readyAt) return (p.pending, address(0), 0);
        return (p.current, p.pending, p.readyAt);
    }

    function coinOf(uint64 repoId) external view returns (Coin memory) {
        return _coin(repoId);
    }

    function isLaunched(uint64 repoId) external view returns (bool) {
        return _indexPlusOne[repoId] != 0;
    }

    function coinCount() external view returns (uint256) {
        return _coins.length;
    }

    /// @notice Coins newest first, with the developer fees each has waiting.
    function latest(uint256 offset, uint256 limit) external view returns (Coin[] memory list, uint256[] memory fees) {
        uint256 n = _coins.length;
        if (offset >= n) return (list, fees);
        uint256 size = n - offset < limit ? n - offset : limit;
        list = new Coin[](size);
        fees = new uint256[](size);
        for (uint256 i; i < size; ++i) {
            list[i] = _coins[n - 1 - offset - i];
            fees[i] = RepoVault(payable(list[i].vault)).pending();
        }
    }

    function _coin(uint64 repoId) internal view returns (Coin storage) {
        uint256 i = _indexPlusOne[repoId];
        if (i == 0) revert UnknownRepo();
        return _coins[i - 1];
    }
}
