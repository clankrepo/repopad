// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {PonsRepoPad} from "../src/PonsRepoPad.sol";
import {PonsRepoVault} from "../src/PonsRepoVault.sol";
import {IPonsEscrow, IPonsFactory} from "../src/IPons.sol";

contract PonsEscrowMock {
    mapping(address => uint256) public balanceOf;

    function credit(address to) external payable {
        balanceOf[to] += msg.value;
    }

    function claim() external {
        uint256 a = balanceOf[msg.sender];
        require(a != 0, "nothing");
        balanceOf[msg.sender] = 0;
        (bool ok,) = msg.sender.call{value: a}("");
        require(ok);
    }
}

contract PonsFactoryMock {
    uint256 public launchFee = 0.0005 ether;
    address public feeEscrow;
    uint160 n = 0x1000;
    address public recipient;
    string public website;

    constructor(address e) {
        feeEscrow = e;
    }

    function launchTokenInstant(IPonsFactory.TokenParams calldata p, uint256 id, address pair, uint256 buy, uint256 min)
        external
        payable
        returns (address, uint256)
    {
        require(msg.value == launchFee && id == 0 && pair == address(0) && buy == 0 && min == 0);
        require(p.creatorTaxBps == 100 && !p.buybackEnabled && p.creatorFeeRecipient != address(0));
        recipient = p.creatorFeeRecipient;
        website = p.socials.website;
        return (address(++n), 1);
    }
}

contract PonsRejector {}

contract PonsReenter {
    PonsRepoPad pad;
    uint256 public blocked;

    constructor(PonsRepoPad p) {
        pad = p;
    }

    receive() external payable {
        try pad.pay(1) {} catch { ++blocked; }
        try pad.collect(1) {} catch { ++blocked; }
        try pad.payTreasury() {} catch { ++blocked; }
    }
}

contract PonsRepoPadTest is Test {
    PonsRepoPad pad;
    PonsEscrowMock escrow;
    PonsFactoryMock factory;
    address bot = makeAddr("bot");
    address treasury = makeAddr("treasury");
    address dev = makeAddr("dev");
    address dev2 = makeAddr("dev2");
    address thief = makeAddr("thief");

    function setUp() public {
        vm.warp(1_800_000_000);
        escrow = new PonsEscrowMock();
        factory = new PonsFactoryMock(address(escrow));
        pad = new PonsRepoPad(address(this), bot, IPonsFactory(address(factory)), treasury, 25);
        vm.deal(bot, 1 ether);
    }

    function _input(uint64 repo, uint64 account) internal pure returns (PonsRepoPad.LaunchInput memory i) {
        i.repoId = repo;
        i.accountId = account;
        i.repo = "ada/fastdb";
        i.tokenName = "FastDB";
        i.symbol = "FASTDB";
    }

    function _launch(uint64 repo, uint64 account) internal {
        vm.prank(bot);
        pad.launch{value: 0.0005 ether}(_input(repo, account));
    }

    function _earn(uint64 repo, uint256 a) internal {
        vm.deal(address(this), a);
        escrow.credit{value: a}(pad.vaultOf(repo));
    }

    function _setPayout(uint64 account, address to, uint256 wait) internal {
        vm.prank(bot);
        pad.requestPayout(account, to);
        vm.warp(block.timestamp + wait);
    }

    function test_launch_onlyBot_oncePerRepo_exactFee() public {
        vm.deal(thief, 1 ether);
        vm.prank(thief);
        vm.expectRevert(PonsRepoPad.NotBot.selector);
        pad.launch{value: 0.0005 ether}(_input(1, 7));
        vm.startPrank(bot);
        vm.expectRevert(PonsRepoPad.WrongLaunchFee.selector);
        pad.launch(_input(1, 7));
        vm.expectRevert(PonsRepoPad.WrongLaunchFee.selector);
        pad.launch{value: 0.0006 ether}(_input(1, 7));
        vm.expectRevert(PonsRepoPad.BadId.selector);
        pad.launch{value: 0.0005 ether}(_input(0, 7));
        vm.expectRevert(PonsRepoPad.BadId.selector);
        pad.launch{value: 0.0005 ether}(_input(1, 0));
        vm.stopPrank();
        _launch(1, 7);
        assertEq(factory.recipient(), pad.vaultOf(1));
        assertEq(factory.website(), "https://github.com/ada/fastdb");
        assertTrue(pad.isLaunched(1));
        assertEq(pad.coinOf(1).accountId, 7);
        vm.prank(bot);
        vm.expectRevert(PonsRepoPad.AlreadyLaunched.selector);
        pad.launch{value: 0.0005 ether}(_input(1, 7));
        assertEq(address(pad).balance, 0);
    }

    function test_dailyLimit() public {
        pad.setDailyLimit(1);
        _launch(1, 7);
        vm.prank(bot);
        vm.expectRevert(PonsRepoPad.DailyLimitReached.selector);
        pad.launch{value: 0.0005 ether}(_input(2, 7));
        vm.warp(block.timestamp + 1 days);
        _launch(2, 7);
    }

    function test_split_90_10() public {
        _launch(1, 7);
        _earn(1, 10 ether);
        (, uint256[] memory fees) = pad.latest(0, 10);
        assertEq(fees[0], 9 ether);
        vm.expectRevert(PonsRepoPad.NoPayoutAddress.selector);
        pad.pay(1);
        _setPayout(7, dev, 1 days);
        pad.pay(1);
        assertEq(dev.balance, 9 ether);
        assertEq(pad.payTreasury(), 1 ether);
        assertEq(treasury.balance, 1 ether);
        // nothing new: nothing moves, and the platform doesn't take a second cut
        assertEq(pad.pay(1), 0);
        assertEq(pad.payTreasury(), 0);
    }

    function test_treasuryDoesntWaitForOwner_andTakesItsPartOnce() public {
        _launch(1, 7);
        _earn(1, 10 ether);
        assertEq(pad.collect(1), 1 ether);
        assertEq(pad.collect(1), 0);
        _earn(1, 1 ether);
        assertEq(pad.collect(1), 0.1 ether);
        pad.payTreasury();
        assertEq(treasury.balance, 1.1 ether);
        assertEq(dev.balance, 0);
        _setPayout(7, dev, 1 days);
        assertEq(pad.pay(1), 9.9 ether);
        assertEq(dev.balance, 9.9 ether);
    }

    function testFuzz_booksBalance(uint96[4] memory a, bool[4] memory early) public {
        _launch(1, 7);
        _setPayout(7, dev, 1 days);
        uint256 total;
        for (uint256 k; k < 4; ++k) {
            if (a[k] != 0) _earn(1, a[k]);
            total += a[k];
            if (early[k]) pad.collect(1);
        }
        (, uint256[] memory fees) = pad.latest(0, 1);
        assertEq(pad.pay(1), fees[0], "the page shows exactly what pay sends");
        pad.payTreasury();
        assertEq(dev.balance + treasury.balance, total);
        assertLe(treasury.balance, total / 10);
        assertGe(treasury.balance + 4, total / 10);
        assertEq(pad.vaultOf(1).balance, 0);
    }

    function test_vaultLockedToPad_andOneRepoCantTouchAnother() public {
        _launch(1, 7);
        _launch(2, 8);
        _earn(1, 1 ether);
        _earn(2, 5 ether);
        PonsRepoVault v = PonsRepoVault(payable(pad.vaultOf(1)));
        vm.startPrank(thief);
        vm.expectRevert(PonsRepoVault.NotPad.selector);
        v.release(thief);
        vm.expectRevert(PonsRepoVault.NotPad.selector);
        v.collect();
        vm.expectRevert(PonsRepoVault.AlreadyInitialized.selector);
        v.initialize(IPonsEscrow(address(escrow)));
        vm.stopPrank();
        PonsRepoVault impl = PonsRepoVault(payable(pad.vaultImplementation()));
        vm.expectRevert(PonsRepoVault.AlreadyInitialized.selector);
        impl.initialize(IPonsEscrow(address(escrow)));
        _setPayout(7, dev, 1 days);
        pad.pay(1);
        assertEq(dev.balance, 0.9 ether);
        vm.expectRevert(PonsRepoPad.NoPayoutAddress.selector);
        pad.pay(2);
        vm.expectRevert(PonsRepoPad.UnknownRepo.selector);
        pad.collect(3);
    }

    function test_change_isSlow_andCanBeCancelled() public {
        _launch(1, 7);
        _setPayout(7, dev, 1 days);
        _earn(1, 1 ether);
        _setPayout(7, thief, 3 days - 1);
        pad.pay(1);
        assertEq(dev.balance, 0.9 ether);
        vm.prank(thief);
        vm.expectRevert(PonsRepoPad.NotAllowed.selector);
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
    }

    function test_firstPayout_waitsADay_ownerCanCancel() public {
        _launch(1, 7);
        _setPayout(7, thief, 1 days - 1);
        vm.expectRevert(PonsRepoPad.NoPayoutAddress.selector);
        pad.pay(1);
        pad.cancelPayout(7);
        vm.expectRevert(PonsRepoPad.NothingPending.selector);
        pad.cancelPayout(7);
    }

    function test_walletMovesItself() public {
        _launch(1, 7);
        _setPayout(7, dev, 1 days);
        vm.prank(thief);
        vm.expectRevert(PonsRepoPad.NotAllowed.selector);
        pad.movePayout(7, thief);
        vm.prank(dev);
        pad.movePayout(7, dev2);
        _earn(1, 1 ether);
        pad.pay(1);
        assertEq(dev2.balance, 0.9 ether);
    }

    function test_rejectingWalletLosesNothing_andDoesntBlockTreasury() public {
        _launch(1, 7);
        _setPayout(7, address(new PonsRejector()), 1 days);
        _earn(1, 1 ether);
        vm.expectRevert(PonsRepoVault.SendFailed.selector);
        pad.pay(1);
        pad.collect(1);
        pad.payTreasury();
        assertEq(treasury.balance, 0.1 ether);
        (, uint256[] memory fees) = pad.latest(0, 1);
        assertEq(fees[0], 0.9 ether);
    }

    function test_reentrancyBlocked() public {
        _launch(1, 7);
        PonsReenter r = new PonsReenter(pad);
        _setPayout(7, address(r), 1 days);
        _earn(1, 1 ether);
        pad.pay(1);
        assertEq(r.blocked(), 3);
        assertEq(address(r).balance, 0.9 ether);
    }

    function test_adminOnlyOwner_andCannotRenounce() public {
        vm.startPrank(thief);
        vm.expectRevert();
        pad.setBot(thief);
        vm.expectRevert();
        pad.setDailyLimit(9);
        vm.expectRevert(PonsRepoPad.NotBot.selector);
        pad.requestPayout(7, thief);
        vm.stopPrank();
        vm.expectRevert(PonsRepoPad.NotAllowed.selector);
        pad.renounceOwnership();
    }
}
