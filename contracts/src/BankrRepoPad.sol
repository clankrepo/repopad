// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {BankrRepoVault} from "./BankrRepoVault.sol";
import {IBankrFactory, IBankrLedger} from "./IBankr.sol";
import {IWETH} from "./IClankerV5.sol";

/// @notice Launches one coin per GitHub repo on ClankRepo's own Bankr launchpad, on Base, and holds its creator fees
///         for the repo owner's account. The payout functions and views are the same as {ClankRepoPad}'s.
///
///         Trust model: `bot` is a server key. It is trusted to report who owns a repo, which address a GitHub
///         account asked to be paid at, and a coin's name and terms. An account's first payout address waits
///         `firstPayoutDelay`, which the owner sets and which may be 0; a stolen bot key could then take the fees of
///         accounts that have no address yet. Replacing an address always waits 3 days, in which the owner or the
///         current payout wallet can cancel it.
///         Bankr is trusted to run its contracts. A launched coin's fees and recipients are fixed there.
/// @dev    Accounts and repos are GitHub's permanent numeric ids, so a recycled username inherits nothing.
contract BankrRepoPad is Ownable2Step, ReentrancyGuard {
    uint64 public constant MAX_FIRST_PAYOUT_DELAY = 7 days;
    uint64 public constant CHANGE_PAYOUT_DELAY = 3 days;

    struct LaunchInput {
        uint64 repoId;
        uint64 accountId; // the GitHub account that owns the repo
        string repo; // "owner/name" at launch time
        bytes launchCall; // the call to Bankr's factory, as its Launch SDK builds it for this contract and `vaultOf`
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

    IBankrFactory public immutable factory;
    IBankrLedger public immutable ledger;
    IWETH public immutable weth;
    address public immutable vaultImplementation;

    address public bot;
    uint32 public dailyLimit;
    uint64 public firstPayoutDelay;
    mapping(uint256 day => uint256) public launchesOn;
    mapping(address token => uint256) public launchedAt;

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
    event FirstPayoutDelayChanged(uint64 delay);

    error NotBot();
    error NotAllowed();
    error AlreadyLaunched();
    error UnknownRepo();
    error BadId();
    error BadAddress();
    error DailyLimitReached();
    error NothingPending();
    error NoPayoutAddress();
    error LaunchFailed();
    error WrongTerms(); // the coin isn't this contract's, isn't paired with WETH, or pays anyone but the vault
    error DelayTooLong();

    modifier onlyBot() {
        if (msg.sender != bot) revert NotBot();
        _;
    }

    constructor(address owner_, address bot_, IBankrFactory factory_, uint32 dailyLimit_, uint64 firstPayoutDelay_)
        Ownable(owner_)
    {
        factory = factory_;
        ledger = IBankrLedger(factory_.ledger());
        weth = IWETH(factory_.weth());
        vaultImplementation = address(new BankrRepoVault());
        // the implementation itself is never used; claim it so nobody else can
        BankrRepoVault(payable(vaultImplementation)).initialize(ledger, weth);
        bot = bot_;
        dailyLimit = dailyLimit_;
        emit BotChanged(bot_);
        emit DailyLimitChanged(dailyLimit_);
        _setFirstPayoutDelay(firstPayoutDelay_);
    }

    // ------------------------------------------------------------------ launch

    function launch(LaunchInput calldata input) external onlyBot nonReentrant returns (address token) {
        if (input.repoId == 0 || input.accountId == 0) revert BadId();
        if (_indexPlusOne[input.repoId] != 0) revert AlreadyLaunched();
        uint256 day = block.timestamp / 1 days;
        if (launchesOn[day] >= dailyLimit) revert DailyLimitReached();
        ++launchesOn[day];

        address vault = Clones.cloneDeterministic(vaultImplementation, bytes32(uint256(input.repoId)));
        BankrRepoVault(payable(vault)).initialize(ledger, weth);
        (bool ok, bytes memory out) = address(factory).call(input.launchCall);
        if (!ok || out.length < 32) {
            // pass Bankr's own reason on
            if (!ok && out.length != 0) {
                assembly ("memory-safe") {
                    revert(add(out, 32), mload(out))
                }
            }
            revert LaunchFailed();
        }
        assembly ("memory-safe") {
            token := mload(add(out, 32))
        }

        // The bot wrote the call, so what matters is read back from Bankr: this contract launched the coin, it trades
        // against WETH, and its vault is the only creator.
        if (factory.launcherOf(token) != address(this) || launchedAt[token] != 0) revert WrongTerms();
        launchedAt[token] = block.timestamp;
        (bytes32 poolId, IBankrFactory.PoolKey memory key) = factory.poolOf(token);
        bool wethIsFirst = key.currency0 == address(weth);
        if ((wethIsFirst ? key.currency1 : key.currency0) != token) revert WrongTerms();
        if (!wethIsFirst && key.currency1 != address(weth)) revert WrongTerms();
        bytes32 bucket = keccak256(abi.encodePacked(poolId, "creator"));
        if (ledger.creatorCount(bucket) != 1 || ledger.creatorShareOf(bucket, vault) == 0) revert WrongTerms();
        BankrRepoVault(payable(vault)).bind(bucket, wethIsFirst);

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
        p.readyAt = uint64(block.timestamp) + (p.current == address(0) ? firstPayoutDelay : CHANGE_PAYOUT_DELAY);
        emit PayoutRequested(accountId, to, p.readyAt);
        _settle(accountId, p);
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
        amount = BankrRepoVault(payable(c.vault)).release(to);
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

    /// @notice How long an account's first payout address waits. 0: it works at once. Addresses already waiting keep
    ///         the time they were given.
    function setFirstPayoutDelay(uint64 delay) external onlyOwner {
        _setFirstPayoutDelay(delay);
    }

    function _setFirstPayoutDelay(uint64 delay) internal {
        if (delay > MAX_FIRST_PAYOUT_DELAY) revert DelayTooLong();
        firstPayoutDelay = delay;
        emit FirstPayoutDelayChanged(delay);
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

    /// @notice Coins newest first, with the fees each has waiting.
    function latest(uint256 offset, uint256 limit) external view returns (Coin[] memory list, uint256[] memory fees) {
        uint256 n = _coins.length;
        if (offset >= n) return (list, fees);
        uint256 size = n - offset < limit ? n - offset : limit;
        list = new Coin[](size);
        fees = new uint256[](size);
        for (uint256 i; i < size; ++i) {
            list[i] = _coins[n - 1 - offset - i];
            fees[i] = BankrRepoVault(payable(list[i].vault)).pending();
        }
    }

    function _coin(uint64 repoId) internal view returns (Coin storage) {
        uint256 i = _indexPlusOne[repoId];
        if (i == 0) revert UnknownRepo();
        return _coins[i - 1];
    }
}
