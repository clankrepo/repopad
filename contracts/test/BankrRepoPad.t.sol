// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {BankrRepoPad} from "../src/BankrRepoPad.sol";
import {BankrRepoVault} from "../src/BankrRepoVault.sol";
import {IBankrFactory, IBankrLedger} from "../src/IBankr.sol";
import {IWETH} from "../src/IClankerV5.sol";

contract WethMock is ERC20("WETH", "WETH") {
    function deposit() external payable {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 a) external {
        _burn(msg.sender, a);
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok);
    }
}

contract LedgerMock {
    WethMock immutable weth;
    mapping(bytes32 => address[]) internal who;
    mapping(bytes32 => bool) public first;
    mapping(bytes32 => mapping(address => uint256)) internal open;
    mapping(address => mapping(address => uint256)) public balances;
    mapping(address => bool) public restricted;

    constructor(WethMock w) {
        weth = w;
    }

    function setClaimRestricted(bool r) external {
        restricted[msg.sender] = r;
    }

    function register(bytes32 b, bool first_, address[] calldata to) external {
        for (uint256 i; i < to.length; ++i) require(to[i].code.length == 0 || restricted[to[i]], "open contract");
        who[b] = to;
        first[b] = first_;
    }

    function credit(bytes32 b, bool settled) external payable {
        weth.deposit{value: msg.value}();
        if (settled) balances[who[b][0]][address(weth)] += msg.value;
        else open[b][who[b][0]] += msg.value;
    }

    function claimable(bytes32 b, address a) external view returns (uint256, uint256) {
        // the other side is a coin amount, which must never be counted as WETH
        return first[b] ? (open[b][a], uint256(777)) : (uint256(777), open[b][a]);
    }

    function creatorCount(bytes32 b) external view returns (uint256) {
        return who[b].length;
    }

    function creatorShareOf(bytes32 b, address a) external view returns (uint256) {
        for (uint256 i; i < who[b].length; ++i) if (who[b][i] == a) return 1e18 / who[b].length;
        return 0;
    }

    function withdraw(bytes32[] calldata b, address[] calldata c) external {
        require(b.length == 1 && c.length == 1 && c[0] == address(weth));
        uint256 a = open[b[0]][msg.sender] + balances[msg.sender][c[0]];
        open[b[0]][msg.sender] = 0;
        balances[msg.sender][c[0]] = 0;
        require(a != 0, "nothing");
        weth.transfer(msg.sender, a);
    }
}

contract BankrFactoryMock {
    LedgerMock public ledger;
    address public weth;
    uint160 n = 0x1000;
    mapping(address => address) public launcherOf;
    mapping(address => IBankrFactory.PoolKey) internal keys;

    error Paused();

    constructor(LedgerMock l, address w) {
        ledger = l;
        weth = w;
    }

    function launch(address[] calldata to, address quote, bool quoteFirst) external returns (address token) {
        token = address(++n);
        launcherOf[token] = msg.sender;
        IBankrFactory.PoolKey storage k = keys[token];
        (k.currency0, k.currency1) = quoteFirst ? (quote, token) : (token, quote);
        ledger.register(keccak256(abi.encodePacked(id(token), "creator")), quoteFirst, to);
    }

    function id(address token) public pure returns (bytes32) {
        return keccak256(abi.encode(token));
    }

    function poolOf(address token) external view returns (bytes32, IBankrFactory.PoolKey memory) {
        return (id(token), keys[token]);
    }

    function paused() external pure {
        revert Paused();
    }

    function same(address token) external pure returns (address) {
        return token;
    }
}

contract BankrRejector {}

contract BankrReenter {
    BankrRepoPad pad;
    uint256 public blocked;

    constructor(BankrRepoPad p) {
        pad = p;
    }

    receive() external payable {
        try pad.pay(1) {} catch { ++blocked; }
    }
}

contract BankrRepoPadTest is Test {
    BankrRepoPad pad;
    LedgerMock ledger;
    BankrFactoryMock factory;
    WethMock weth;
    address bot = makeAddr("bot");
    address dev = makeAddr("dev");
    address dev2 = makeAddr("dev2");
    address thief = makeAddr("thief");

    function setUp() public {
        vm.warp(1_800_000_000);
        weth = new WethMock();
        ledger = new LedgerMock(weth);
        factory = new BankrFactoryMock(ledger, address(weth));
        pad = new BankrRepoPad(address(this), bot, IBankrFactory(address(factory)), 25, 0);
    }

    function _one(address a) internal pure returns (address[] memory l) {
        l = new address[](1);
        l[0] = a;
    }

    function _call(address[] memory to, address quote, bool first) internal view returns (bytes memory) {
        return abi.encodeCall(factory.launch, (to, quote, first));
    }

    function _input(uint64 repo, uint64 account, bytes memory call)
        internal
        pure
        returns (BankrRepoPad.LaunchInput memory)
    {
        return BankrRepoPad.LaunchInput(repo, account, "ada/fastdb", call);
    }

    function _good(uint64 repo, uint64 account) internal view returns (BankrRepoPad.LaunchInput memory) {
        return _input(repo, account, _call(_one(pad.vaultOf(repo)), address(weth), repo % 2 == 0));
    }

    function _launch(uint64 repo, uint64 account) internal returns (address) {
        BankrRepoPad.LaunchInput memory i = _good(repo, account);
        vm.prank(bot);
        return pad.launch(i);
    }

    function _refused(BankrRepoPad.LaunchInput memory i, bytes4 why) internal {
        vm.prank(bot);
        vm.expectRevert(why);
        pad.launch(i);
    }

    function _earn(uint64 repo, uint256 a, bool settled) internal {
        vm.deal(address(this), a);
        bytes32 b = BankrRepoVault(payable(pad.vaultOf(repo))).bucket();
        ledger.credit{value: a}(b, settled);
    }

    function _setPayout(uint64 account, address to, uint256 wait) internal {
        vm.prank(bot);
        pad.requestPayout(account, to);
        vm.warp(block.timestamp + wait);
    }

    function test_launch_onlyBot_oncePerRepo() public {
        BankrRepoPad.LaunchInput memory i = _good(1, 7);
        vm.prank(thief);
        vm.expectRevert(BankrRepoPad.NotBot.selector);
        pad.launch(i);
        _refused(_good(0, 7), BankrRepoPad.BadId.selector);
        _refused(_good(1, 0), BankrRepoPad.BadId.selector);
        address token = _launch(1, 7);
        assertTrue(pad.isLaunched(1));
        assertEq(pad.coinOf(1).token, token);
        assertEq(pad.coinOf(1).vault, pad.vaultOf(1));
        assertTrue(ledger.restricted(pad.vaultOf(1)));
        _refused(_good(1, 7), BankrRepoPad.AlreadyLaunched.selector);
    }

    function test_refusesACoinThatPaysAnyoneElse() public {
        address v = pad.vaultOf(1);
        address[] memory two = new address[](2);
        (two[0], two[1]) = (v, thief);
        _refused(_input(1, 7, _call(_one(thief), address(weth), true)), BankrRepoPad.WrongTerms.selector);
        _refused(_input(1, 7, _call(two, address(weth), true)), BankrRepoPad.WrongTerms.selector);
        _refused(_input(1, 7, _call(_one(v), address(0xBEEF), true)), BankrRepoPad.WrongTerms.selector);
        _refused(_input(1, 7, _call(_one(v), address(0xBEEF), false)), BankrRepoPad.WrongTerms.selector);
        assertFalse(pad.isLaunched(1));
        assertEq(pad.launchesOn(block.timestamp / 1 days), 0, "a refused launch doesn't use up the day");
    }

    function test_refusesACoinThatIsntNew() public {
        address mine = _launch(1, 7);
        _refused(_input(2, 7, abi.encodeCall(factory.same, (mine))), BankrRepoPad.WrongTerms.selector);
        vm.prank(thief);
        address other = factory.launch(_one(thief), address(weth), true);
        _refused(_input(2, 7, abi.encodeCall(factory.same, (other))), BankrRepoPad.WrongTerms.selector);
    }

    function test_passesBankrsReasonOn() public {
        _refused(_input(1, 7, abi.encodeCall(factory.paused, ())), BankrFactoryMock.Paused.selector);
        _refused(_input(1, 7, hex"deadbeef"), BankrRepoPad.LaunchFailed.selector);
    }

    function test_dailyLimit() public {
        pad.setDailyLimit(1);
        _launch(1, 7);
        _refused(_good(2, 7), BankrRepoPad.DailyLimitReached.selector);
        vm.warp(block.timestamp + 1 days);
        _launch(2, 7);
    }

    function testFuzz_paysEverythingAsEth(uint96[4] memory a, bool[4] memory settled, bool second) public {
        uint64 repo = second ? 2 : 1;
        _launch(repo, 7);
        _setPayout(7, dev, 0);
        uint256 total;
        for (uint256 k; k < 4; ++k) {
            if (a[k] != 0) _earn(repo, a[k], settled[k]);
            total += a[k];
        }
        (, uint256[] memory fees) = pad.latest(0, 1);
        assertEq(fees[0], total);
        assertEq(pad.pay(repo), total);
        assertEq(dev.balance, total);
        assertEq(pad.pay(repo), 0, "and nothing is paid twice");
    }

    function test_firstAddressWorksAtOnce_changesWait_andCanBeCancelled() public {
        _launch(1, 7);
        _earn(1, 1 ether, false);
        vm.expectRevert(BankrRepoPad.NoPayoutAddress.selector);
        pad.pay(1);
        _setPayout(7, dev, 0);
        pad.pay(1);
        assertEq(dev.balance, 1 ether);

        _setPayout(7, thief, 3 days - 1);
        _earn(1, 1 ether, false);
        pad.pay(1);
        assertEq(dev.balance, 2 ether);
        vm.prank(thief);
        vm.expectRevert(BankrRepoPad.NotAllowed.selector);
        pad.cancelPayout(7);
        vm.prank(dev);
        pad.cancelPayout(7);
        vm.warp(block.timestamp + 30 days);
        (address current, address pending,) = pad.payoutOf(7);
        assertEq(current, dev);
        assertEq(pending, address(0));
        _setPayout(7, dev2, 3 days);
        (current,,) = pad.payoutOf(7);
        assertEq(current, dev2);
        vm.prank(dev2);
        pad.movePayout(7, dev);
        (current,,) = pad.payoutOf(7);
        assertEq(current, dev);
    }

    function test_ownerCanAddAWaitForFirstAddresses() public {
        _launch(1, 7);
        pad.setFirstPayoutDelay(1 days);
        _setPayout(7, thief, 1 days - 1);
        vm.expectRevert(BankrRepoPad.NoPayoutAddress.selector);
        pad.pay(1);
        pad.cancelPayout(7);
        vm.expectRevert(BankrRepoPad.NothingPending.selector);
        pad.cancelPayout(7);
        vm.expectRevert(BankrRepoPad.DelayTooLong.selector);
        pad.setFirstPayoutDelay(7 days + 1);
    }

    function test_vaultLockedToPad_andOneRepoCantTouchAnother() public {
        _launch(1, 7);
        _launch(2, 8);
        _earn(1, 1 ether, false);
        _earn(2, 5 ether, true);
        BankrRepoVault v = BankrRepoVault(payable(pad.vaultOf(1)));
        IBankrLedger l = IBankrLedger(address(ledger));
        IWETH w = IWETH(address(weth));
        vm.startPrank(thief);
        vm.expectRevert(BankrRepoVault.NotPad.selector);
        v.release(thief);
        vm.expectRevert(BankrRepoVault.NotPad.selector);
        v.bind(bytes32(uint256(1)), true);
        vm.expectRevert(BankrRepoVault.AlreadyInitialized.selector);
        v.initialize(l, w);
        BankrRepoVault impl = BankrRepoVault(payable(pad.vaultImplementation()));
        vm.expectRevert(BankrRepoVault.AlreadyInitialized.selector);
        impl.initialize(l, w);
        vm.stopPrank();
        _setPayout(7, dev, 0);
        pad.pay(1);
        assertEq(dev.balance, 1 ether);
        vm.expectRevert(BankrRepoPad.NoPayoutAddress.selector);
        pad.pay(2);
        vm.expectRevert(BankrRepoPad.UnknownRepo.selector);
        pad.pay(3);
    }

    function test_rejectingWalletLosesNothing() public {
        _launch(1, 7);
        _setPayout(7, address(new BankrRejector()), 0);
        _earn(1, 1 ether, false);
        vm.expectRevert(BankrRepoVault.SendFailed.selector);
        pad.pay(1);
        (, uint256[] memory fees) = pad.latest(0, 1);
        assertEq(fees[0], 1 ether);
    }

    function test_reentrancyBlocked() public {
        _launch(1, 7);
        BankrReenter r = new BankrReenter(pad);
        _setPayout(7, address(r), 0);
        _earn(1, 1 ether, false);
        pad.pay(1);
        assertEq(r.blocked(), 1);
        assertEq(address(r).balance, 1 ether);
    }

    function test_adminOnlyOwner_andCannotRenounce() public {
        vm.startPrank(thief);
        vm.expectRevert();
        pad.setBot(thief);
        vm.expectRevert();
        pad.setDailyLimit(9);
        vm.expectRevert();
        pad.setFirstPayoutDelay(1);
        vm.expectRevert(BankrRepoPad.NotBot.selector);
        pad.requestPayout(7, thief);
        vm.stopPrank();
        vm.expectRevert(BankrRepoPad.NotAllowed.selector);
        pad.renounceOwnership();
    }
}
