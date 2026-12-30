// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PonsRepoPad} from "../src/PonsRepoPad.sol";
import {IPonsEscrow, IPonsFactory} from "../src/IPons.sol";
import {IPoolManager, PoolKey} from "../src/IClankerV5.sol";
import {Swapper} from "./ClankRepoFork.t.sol";

interface IPonsHook {
    function sweepPoolFees(bytes32 poolId, uint256 which) external;
    function feeSweepOperator() external view returns (address);
}

interface IPonsToken {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
}

/// Against the live Pons contracts on a Robinhood Chain fork. Needs PONS_RPC_URL.
contract PonsRepoForkTest is Test {
    IPonsFactory constant FACTORY = IPonsFactory(0x134216dE473810945cD63d6c874e7a5c42E64ced);
    PonsRepoPad pad;
    address bot = makeAddr("rc-bot");
    address dev = makeAddr("rc-dev");
    address treasury = vm.envOr("PAD_TREASURY", makeAddr("rc-treasury"));
    address trader = makeAddr("rc-trader");

    function setUp() public {
        string memory rpc = vm.envOr("PONS_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        pad = new PonsRepoPad(address(this), bot, FACTORY, treasury, 10);
        vm.deal(bot, 1 ether);
        vm.deal(trader, 100 ether);
    }

    function test_fork_launchTradeSweepAndPay() public {
        PonsRepoPad.LaunchInput memory i;
        i.repoId = 123456;
        i.accountId = 777;
        i.repo = "octo/fastdb";
        i.tokenName = "Fast DB";
        i.symbol = "FASTDB";
        i.logo = "https://www.clankrepo.xyz/logo/123456";
        i.description = "The coin of github.com/octo/fastdb, launched by the repo's owner.";
        i.expectedEconomics = FACTORY.previewLaunchEconomics(0, address(0));
        i.salt = keccak256("x");
        uint256 fee = FACTORY.launchFee();
        vm.prank(bot);
        uint256 g = gasleft();
        address token = pad.launch{value: fee}(i);
        console.log("launch gas", g - gasleft(), "fee", fee);

        assertEq(IPonsToken(token).name(), "Fast DB");
        assertEq(IPonsToken(token).symbol(), "FASTDB");
        IPonsFactory.LaunchedToken memory l = FACTORY.getLaunchedToken(token);
        address vault = pad.vaultOf(i.repoId);
        assertEq(l.creatorFeeRecipient, vault);
        assertEq(l.creatorTaxBps, 100);
        assertFalse(l.buybackEnabled);
        assertEq(l.pairToken, address(0));

        vm.warp(block.timestamp + 60);
        PoolKey memory key = PoolKey(address(0), token, l.poolFee, l.tickSpacing, FACTORY.hookOf(token));
        Swapper s = new Swapper(IPoolManager(FACTORY.poolManager()));
        vm.startPrank(trader);
        s.buy{value: 1 ether}(key, trader);
        vm.stopPrank();
        assertGt(IERC20(token).balanceOf(trader), 0);

        (, uint256[] memory fees) = pad.latest(0, 1);
        assertEq(fees[0], 0, "not swept yet");
        vm.prank(IPonsHook(key.hooks).feeSweepOperator());
        IPonsHook(key.hooks).sweepPoolFees(keccak256(abi.encode(key)), 0);
        uint256 owed = IPonsEscrow(FACTORY.feeEscrow()).balanceOf(vault);
        // 70% of the 1% fee plus the whole 1% tax
        assertApproxEqRel(owed, 0.017 ether, 0.001e18);

        (, fees) = pad.latest(0, 1);
        vm.prank(bot);
        pad.requestPayout(777, dev);
        vm.warp(block.timestamp + 1 days);
        uint256 t0 = treasury.balance;
        assertEq(pad.pay(i.repoId), fees[0]);
        assertEq(dev.balance, owed - owed / 10);
        pad.payTreasury();
        assertEq(treasury.balance - t0, owed / 10);
    }
}
