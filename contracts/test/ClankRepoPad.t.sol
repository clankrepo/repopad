// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ClankRepoPad} from "../src/ClankRepoPad.sol";
import {RepoVault} from "../src/RepoVault.sol";
import {IClankerV5Factory, IClankerV5FeeEscrow, IWETH} from "../src/IClankerV5.sol";

contract MockWeth {
    mapping(address => uint256) public balanceOf;

    function mint(address to) external payable {
        balanceOf[to] += msg.value;
    }

    function withdraw(uint256 a) external {
        balanceOf[msg.sender] -= a;
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok);
    }
}

contract MockEscrow {
    mapping(address => mapping(address => uint256)) public owed;
    MockWeth weth;

    constructor(MockWeth w) {
        weth = w;
    }

    function credit(address to, bool asWeth) external payable {
        owed[to][asWeth ? address(weth) : address(0)] += msg.value;
    }

    function claimFor(address to, address cur) external {
        uint256 a = owed[to][cur];
        require(a != 0, "nothing");
        owed[to][cur] = 0;
        if (cur == address(0)) {
            (bool ok,) = to.call{value: a}("");
            require(ok);
        } else {
            weth.mint{value: a}(to);
        }
    }
}

contract MockFactory {
    uint256 public nativeLaunchFee;
    uint160 n = 0x1000;
    IClankerV5Factory.LaunchParams last;

    function setFee(uint256 f) external {
        nativeLaunchFee = f;
    }

    function createLaunch(IClankerV5Factory.LaunchParams calldata p) external payable returns (address, bytes32) {
        require(msg.value == nativeLaunchFee && p.creator == p.creatorFeeRecipient && !p.metadataEditable);
        IClankerV5Factory.TaxConfiguration calldata t = p.taxConfiguration;
        require(
            t.creatorAllocationShare + t.burnAllocationShare + t.dividendAllocationShare + t.integratorAllocationShare
                == 1e8,
            "shares"
        );
        return (address(++n), bytes32(0));
    }
}

contract Rejector {}

contract Reenter {
    ClankRepoPad pad;
    bool public blocked;

    constructor(ClankRepoPad p) {
        pad = p;
    }

    receive() external payable {
        try pad.pay(1) {} catch {
            blocked = true;
        }
    }
}

contract ClankRepoPadTest is Test {
    ClankRepoPad pad;
    MockFactory factory;
    MockEscrow escrow;
    MockWeth weth;
    address owner = makeAddr("owner");
    address bot = makeAddr("bot");
    address dev = makeAddr("dev");
    address thief = makeAddr("thief");
    uint64 constant REPO = 1;
    uint64 constant ACC = 77;

    function setUp() public {
        vm.warp(1_800_000_000);
        weth = new MockWeth();
        escrow = new MockEscrow(weth);
        factory = new MockFactory();
        pad = new ClankRepoPad(
            owner,
            bot,
            IClankerV5Factory(address(factory)),
            IClankerV5FeeEscrow(address(escrow)),
            IWETH(address(weth)),
            makeAddr("treasury"),
            3
        );
        vm.deal(address(this), 1000 ether);
    }

    function _in(uint64 repo, uint64 acc) internal view returns (ClankRepoPad.LaunchInput memory i) {
        i.repoId = repo;
        i.accountId = acc;
        i.repo = "octo/fastdb";
        i.tokenName = "fastdb";
        i.symbol = "FASTDB";
        i.deadline = uint64(block.timestamp + 60);
    }

    function _launch(uint64 repo, uint64 acc) internal returns (ClankRepoPad.Coin memory) {
        vm.prank(bot);
        pad.launch(_in(repo, acc));
        return pad.coinOf(repo);
    }

    function _setPayout(address to) internal {
        vm.prank(bot);
        pad.requestPayout(ACC, to);
        (,, uint64 at) = pad.payoutOf(ACC);
        vm.warp(at);
    }

    function test_launch_onlyBot_oncePerRepo() public {
        vm.expectRevert(ClankRepoPad.NotBot.selector);
        pad.launch(_in(REPO, ACC));
        ClankRepoPad.Coin memory c = _launch(REPO, ACC);
        assertEq(c.vault, pad.vaultOf(REPO));
        assertTrue(pad.isLaunched(REPO));
        vm.prank(bot);
        vm.expectRevert(ClankRepoPad.AlreadyLaunched.selector);
        pad.launch(_in(REPO, 5));
    }

    function test_launch_rejectsZeroIdsAndWrongFee() public {
        vm.startPrank(bot);
        vm.expectRevert(ClankRepoPad.BadId.selector);
        pad.launch(_in(0, ACC));
        vm.expectRevert(ClankRepoPad.BadId.selector);
        pad.launch(_in(REPO, 0));
        vm.stopPrank();
        factory.setFee(1 ether);
        vm.deal(bot, 2 ether);
        vm.startPrank(bot);
        vm.expectRevert(ClankRepoPad.WrongLaunchFee.selector);
        pad.launch(_in(REPO, ACC));
        pad.launch{value: 1 ether}(_in(REPO, ACC));
        vm.stopPrank();
    }

    function test_dailyLimit() public {
        for (uint64 i = 1; i <= 3; ++i) _launch(i, ACC);
        vm.prank(bot);
        vm.expectRevert(ClankRepoPad.DailyLimitReached.selector);
        pad.launch(_in(4, ACC));
        vm.warp(block.timestamp + 1 days);
        _launch(4, ACC);
        vm.prank(owner);
        pad.setDailyLimit(0);
        vm.prank(bot);
        vm.expectRevert(ClankRepoPad.DailyLimitReached.selector);
        pad.launch(_in(5, ACC));
    }

    function test_feesWaitThenPay_bothCurrencies() public {
        address vault = _launch(REPO, ACC).vault;
        escrow.credit{value: 1 ether}(vault, false);
        escrow.credit{value: 2 ether}(vault, true);
        assertEq(RepoVault(payable(vault)).pending(), 3 ether);
        vm.expectRevert(ClankRepoPad.NoPayoutAddress.selector);
        pad.pay(REPO);

        vm.prank(bot);
        pad.requestPayout(ACC, dev);
        vm.warp(block.timestamp + 1 days - 1);
        vm.expectRevert(ClankRepoPad.NoPayoutAddress.selector);
        pad.pay(REPO);
        vm.warp(block.timestamp + 1);
        vm.prank(thief); // anyone can trigger it, only dev is paid
        assertEq(pad.pay(REPO), 3 ether);
        assertEq(dev.balance, 3 ether);
        assertEq(pad.pay(REPO), 0);
    }

    function test_change_isSlow_oldWalletKeepsEarningAndCanCancel() public {
        address vault = _launch(REPO, ACC).vault;
        _setPayout(dev);
        vm.prank(bot);
        pad.requestPayout(ACC, thief);
        vm.warp(block.timestamp + 3 days - 1);
        escrow.credit{value: 1 ether}(vault, false);
        pad.pay(REPO);
        assertEq(dev.balance, 1 ether);
        vm.prank(thief);
        vm.expectRevert(ClankRepoPad.NotAllowed.selector);
        pad.cancelPayout(ACC);
        vm.prank(dev);
        pad.cancelPayout(ACC);
        vm.warp(block.timestamp + 30 days);
        escrow.credit{value: 1 ether}(vault, false);
        pad.pay(REPO);
        assertEq(dev.balance, 2 ether);
        assertEq(thief.balance, 0);
    }

    function test_ownerCancelsFirstPayout_andNobodyCancelsWhenSettled() public {
        vm.prank(bot);
        pad.requestPayout(ACC, thief);
        vm.prank(owner);
        pad.cancelPayout(ACC);
        (address cur, address pen,) = pad.payoutOf(ACC);
        assertEq(cur, address(0));
        assertEq(pen, address(0));
        _setPayout(dev);
        vm.prank(owner);
        vm.expectRevert(ClankRepoPad.NothingPending.selector);
        pad.cancelPayout(ACC);
        (cur,,) = pad.payoutOf(ACC);
        assertEq(cur, dev, "the owner can't undo a wallet that is in use");
    }

    /// address(0) is `current` before the first payout: that must not let anyone pass the caller checks.
    function test_noCurrentWallet_noOneCanMove() public {
        vm.prank(thief);
        vm.expectRevert(ClankRepoPad.NotAllowed.selector);
        pad.movePayout(ACC, thief);
        vm.prank(bot);
        pad.requestPayout(ACC, dev);
        vm.prank(bot);
        vm.expectRevert(ClankRepoPad.NotAllowed.selector);
        pad.cancelPayout(ACC);
    }

    function test_walletMovesItself_dropsPending() public {
        _setPayout(dev);
        vm.prank(bot);
        pad.requestPayout(ACC, thief);
        address next = makeAddr("next");
        vm.prank(dev);
        pad.movePayout(ACC, next);
        vm.warp(block.timestamp + 30 days);
        (address cur,,) = pad.payoutOf(ACC);
        assertEq(cur, next);
    }

    function test_repeatRequestRestartsClock() public {
        vm.prank(bot);
        pad.requestPayout(ACC, dev);
        vm.warp(block.timestamp + 23 hours);
        vm.prank(bot);
        pad.requestPayout(ACC, thief);
        vm.warp(block.timestamp + 2 hours);
        (address cur,,) = pad.payoutOf(ACC);
        assertEq(cur, address(0));
    }

    function test_rejectingWalletLosesNothing() public {
        address vault = _launch(REPO, ACC).vault;
        address bad = address(new Rejector());
        _setPayout(bad);
        escrow.credit{value: 1 ether}(vault, false);
        vm.expectRevert(RepoVault.SendFailed.selector);
        pad.pay(REPO);
        assertEq(RepoVault(payable(vault)).pending(), 1 ether);
    }

    function test_reentrancyBlocked() public {
        address vault = _launch(REPO, ACC).vault;
        Reenter r = new Reenter(pad);
        _setPayout(address(r));
        escrow.credit{value: 1 ether}(vault, false);
        pad.pay(REPO);
        assertTrue(r.blocked());
        assertEq(address(r).balance, 1 ether);
    }

    function test_vaultLockedToPad() public {
        address payable vault = payable(_launch(REPO, ACC).vault);
        vm.expectRevert(RepoVault.NotPad.selector);
        RepoVault(vault).release(thief);
        vm.expectRevert(RepoVault.AlreadyInitialized.selector);
        RepoVault(vault).initialize(IClankerV5FeeEscrow(address(1)), IWETH(address(1)));
        address payable impl = payable(pad.vaultImplementation());
        vm.expectRevert(RepoVault.AlreadyInitialized.selector);
        RepoVault(impl).initialize(IClankerV5FeeEscrow(address(1)), IWETH(address(1)));
    }

    function test_accountsAreSeparate() public {
        address v1 = _launch(1, ACC).vault;
        address v2 = _launch(2, 88).vault;
        escrow.credit{value: 1 ether}(v1, false);
        escrow.credit{value: 5 ether}(v2, false);
        _setPayout(dev);
        pad.pay(1);
        vm.expectRevert(ClankRepoPad.NoPayoutAddress.selector);
        pad.pay(2);
        assertEq(dev.balance, 1 ether);
    }

    function test_latest_pages() public {
        for (uint64 i = 1; i <= 3; ++i) _launch(i, ACC);
        (ClankRepoPad.Coin[] memory l,) = pad.latest(0, 2);
        assertEq(l.length, 2);
        assertEq(l[0].repoId, 3);
        (l,) = pad.latest(2, type(uint256).max);
        assertEq(l.length, 1);
        assertEq(l[0].repoId, 1);
        (l,) = pad.latest(3, 5);
        assertEq(l.length, 0);
    }

    function test_adminOnlyOwner() public {
        vm.startPrank(bot);
        vm.expectRevert();
        pad.setBot(thief);
        vm.expectRevert();
        pad.setDailyLimit(9);
        vm.stopPrank();
    }

    function test_ownerCannotRenounce() public {
        vm.prank(owner);
        vm.expectRevert(ClankRepoPad.NotAllowed.selector);
        pad.renounceOwnership();
        assertEq(pad.owner(), owner);
    }

    /// The admin role on its own must never be a way to reach fees.
    function test_ownerAloneCannotSetPayoutOrPayItself() public {
        address vault = _launch(REPO, ACC).vault;
        escrow.credit{value: 1 ether}(vault, false);
        vm.startPrank(owner);
        vm.expectRevert(ClankRepoPad.NotBot.selector);
        pad.requestPayout(ACC, owner);
        vm.expectRevert(ClankRepoPad.NotAllowed.selector);
        pad.movePayout(ACC, owner);
        vm.expectRevert(RepoVault.NotPad.selector);
        RepoVault(payable(vault)).release(owner);
        vm.stopPrank();
    }

    /// Whatever the bot does, a wallet in use can't be replaced in under three days.
    function testFuzz_botCannotRushAChange(uint32[4] memory gaps) public {
        _setPayout(dev);
        uint256 last;
        for (uint256 i; i < 4; ++i) {
            vm.prank(bot);
            pad.requestPayout(ACC, thief);
            last = block.timestamp;
            vm.warp(last + bound(gaps[i], 0, 3 days - 1));
            (address cur,,) = pad.payoutOf(ACC);
            assertEq(cur, dev);
        }
        vm.warp(last + 3 days);
        (address now_,,) = pad.payoutOf(ACC);
        assertEq(now_, thief);
    }
}
