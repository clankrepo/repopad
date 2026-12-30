// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPonsEscrow, IPonsFactory} from "./IPons.sol";
import {PonsRepoVault} from "./PonsRepoVault.sol";

/// @notice Launches one Pons coin per GitHub repo on Robinhood Chain and holds its creator fees for the repo owner's
///         account. The payout rules and views are the same as {ClankRepoPad}'s on Base.
///
///         Trust model: `bot` is a server key. It is trusted to report who owns a repo and which address a GitHub
///         account asked to be paid at. What it cannot do is take money quickly: every address it sets waits out a
///         public delay, during which the owner (or the current payout wallet) can cancel it.
///         Pons is trusted too: its owner can redirect any coin's creator fees, and its operator decides when fees
///         are swept into the escrow.
/// @dev    Accounts and repos are GitHub's permanent numeric ids, so a recycled username inherits nothing.
contract PonsRepoPad is Ownable2Step, ReentrancyGuard {
    uint16 public constant CREATOR_TAX_BPS = 100; // on top of Pons' 1%, so a trade pays 2%, as on Base
    uint256 public constant LAUNCH_CONFIG = 0;

    uint64 public constant FIRST_PAYOUT_DELAY = 1 days;
    uint64 public constant CHANGE_PAYOUT_DELAY = 3 days;

    struct LaunchInput {
        uint64 repoId;
        uint64 accountId; // the GitHub account that owns the repo
        string repo; // "owner/name" at launch time
        string tokenName;
        string symbol;
        string logo; // image URL
        string description;
        bytes32 expectedEconomics; // factory.previewLaunchEconomics(0, ETH), so changed terms revert
        bytes32 salt;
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

    IPonsFactory public immutable factory;
    IPonsEscrow public immutable escrow;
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
    event TreasuryPaid(uint256 amount);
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
    error SendFailed();

    modifier onlyBot() {
        if (msg.sender != bot) revert NotBot();
        _;
    }

    constructor(address owner_, address bot_, IPonsFactory factory_, address treasury_, uint32 dailyLimit_)
        Ownable(owner_)
    {
        if (treasury_ == address(0)) revert BadAddress();
        factory = factory_;
        escrow = IPonsEscrow(factory_.feeEscrow());
        treasury = treasury_;
        vaultImplementation = address(new PonsRepoVault());
        // the implementation itself is never used; claim it so nobody else can
        PonsRepoVault(payable(vaultImplementation)).initialize(escrow);
        bot = bot_;
        dailyLimit = dailyLimit_;
        emit BotChanged(bot_);
        emit DailyLimitChanged(dailyLimit_);
    }

    /// @dev Vaults send the platform's part here. Everything the pad holds belongs to the treasury.
    receive() external payable {}

    // ------------------------------------------------------------------ launch

    function launch(LaunchInput calldata input) external payable onlyBot nonReentrant returns (address token) {
        if (input.repoId == 0 || input.accountId == 0) revert BadId();
        if (_indexPlusOne[input.repoId] != 0) revert AlreadyLaunched();
        if (msg.value != factory.launchFee()) revert WrongLaunchFee();
        uint256 day = block.timestamp / 1 days;
        if (launchesOn[day] >= dailyLimit) revert DailyLimitReached();
        ++launchesOn[day];

        address vault = Clones.cloneDeterministic(vaultImplementation, bytes32(uint256(input.repoId)));
        PonsRepoVault(payable(vault)).initialize(escrow);
        IPonsFactory.TokenParams memory p;
        p.name = input.tokenName;
        p.symbol = input.symbol;
        p.logo = input.logo;
        p.description = input.description;
        p.socials.website = string.concat("https://github.com/", input.repo);
        p.creatorFeeRecipient = vault;
        p.creatorTaxBps = CREATOR_TAX_BPS;
        p.expectedEconomics = input.expectedEconomics;
        p.salt = input.salt;
        // ETH pair, no opening buy, buyback off
        (token,) = factory.launchTokenInstant{value: msg.value}(p, LAUNCH_CONFIG, address(0), 0, 0);

        _coins.push(Coin(input.repoId, input.accountId, uint64(block.timestamp), token, vault, input.repo));
        _indexPlusOne[input.repoId] = _coins.length;
        emit Launched(input.repoId, input.accountId, token, vault, input.repo);
    }

    function vaultOf(uint64 repoId) public view returns (address) {
        return Clones.predictDeterministicAddress(vaultImplementation, bytes32(uint256(repoId)));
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
        amount = PonsRepoVault(payable(c.vault)).release(to);
        emit Paid(repoId, c.accountId, to, amount);
    }

    /// @notice Splits a coin's fees now, so ClankRepo's part doesn't wait for the owner. Anyone can call it.
    function collect(uint64 repoId) external nonReentrant returns (uint256 platform) {
        platform = PonsRepoVault(payable(_coin(repoId).vault)).collect();
    }

    /// @notice Sends ClankRepo's collected part to the treasury. Anyone can call it.
    function payTreasury() external nonReentrant returns (uint256 amount) {
        amount = address(this).balance;
        (bool ok,) = treasury.call{value: amount}("");
        if (!ok) revert SendFailed();
        emit TreasuryPaid(amount);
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
            fees[i] = PonsRepoVault(payable(list[i].vault)).pending();
        }
    }

    function _coin(uint64 repoId) internal view returns (Coin storage) {
        uint256 i = _indexPlusOne[repoId];
        if (i == 0) revert UnknownRepo();
        return _coins[i - 1];
    }
}
