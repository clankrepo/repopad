// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ClankRepoPad} from "../src/ClankRepoPad.sol";
import {RepoVault} from "../src/RepoVault.sol";
import "../src/IClankerV5.sol";

interface IFactoryReads {
    function configVersion() external view returns (uint64);
    function tokenDeployer() external view returns (address);
    function launchTokenInitCodeHash(IClankerV5Factory.LaunchParams calldata) external view returns (bytes32);
}

interface IMeta {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function extraMetadata(string calldata) external view returns (string memory);
}

contract Swapper {
    IPoolManager immutable pm;

    constructor(IPoolManager p) {
        pm = p;
    }

    receive() external payable {}

    function buy(PoolKey memory key, address to) external payable {
        pm.unlock(abi.encode(key, true, msg.value, to));
    }

    function sell(PoolKey memory key, uint256 amount, address to) external {
        IERC20(key.currency1).transferFrom(msg.sender, address(this), amount);
        pm.unlock(abi.encode(key, false, amount, to));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm));
        (PoolKey memory key, bool isBuy, uint256 a, address to) = abi.decode(data, (PoolKey, bool, uint256, address));
        int256 d = pm.swap(
            key,
            SwapParams(isBuy, -int256(a), isBuy ? 4295128740 : 1461446703485210103287273052203988822378723970341),
            ""
        );
        _settle(key.currency0, int128(d >> 128), to);
        _settle(key.currency1, int128(d), to);
        return "";
    }

    function _settle(address c, int128 d, address to) internal {
        if (d > 0) pm.take(c, to, uint128(d));
        if (d >= 0) return;
        uint256 owed = uint128(-d);
        pm.sync(c);
        if (c == address(0)) {
            pm.settle{value: owed}();
        } else {
            IERC20(c).transfer(address(pm), owed);
            pm.settle();
        }
    }
}

/// Against the live Clanker v5 contracts on a Base fork. Needs BASE_RPC_URL.
contract ClankRepoForkTest is Test {
    address constant FACTORY = 0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0;
    address constant ESCROW = 0x5dd237d1f716C65426CCd2FAe82B95109825FA61;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    ClankRepoPad pad;
    address bot = makeAddr("rc-bot");
    address dev = makeAddr("rc-dev");
    /// PAD_TREASURY rehearses with the real wallet, which may run smart-wallet code
    address treasury = vm.envOr("PAD_TREASURY", makeAddr("rc-treasury"));
    address trader = makeAddr("rc-trader");

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        pad = new ClankRepoPad(
            address(this), bot, IClankerV5Factory(FACTORY), IClankerV5FeeEscrow(ESCROW), IWETH(WETH), treasury, 10
        );
        vm.deal(bot, 1 ether);
        vm.deal(trader, 100 ether);
    }

    function test_fork_launchTradeAndPay() public {
        ClankRepoPad.LaunchInput memory i;
        i.repoId = 123456;
        i.accountId = 777;
        i.repo = "octo/fastdb";
        i.tokenName = "fastdb";
        i.symbol = "FASTDB";
        i.contractURI = "https://example.com/m/123456";
        i.configVersion = IFactoryReads(FACTORY).configVersion();
        i.deadline = uint64(block.timestamp + 600);
        i.salt = _mine(i);
        uint256 fee = IClankerV5Factory(FACTORY).nativeLaunchFee();
        uint256 g = gasleft();
        vm.prank(bot);
        address token = pad.launch{value: fee}(i);
        console.log("launch gas", g - gasleft());

        address vault = pad.vaultOf(i.repoId);
        assertEq(IClankerV5Factory(FACTORY).currentCreatorOf(token), vault);
        assertEq(IMeta(token).name(), "fastdb");
        assertEq(IMeta(token).symbol(), "FASTDB");
        assertEq(IMeta(token).extraMetadata("github"), "https://github.com/octo/fastdb");

        IClankerV5FactoryPool f = IClankerV5FactoryPool(FACTORY);
        Swapper s = new Swapper(IPoolManager(f.poolManager()));
        PoolKey memory key = PoolKey(address(0), token, 0, f.tickSpacing(), f.hook());
        vm.warp(block.timestamp + 1 hours); // past anti-snipe
        for (uint256 n; n < 5; ++n) {
            vm.startPrank(trader);
            s.buy{value: 1 ether}(key, trader);
            uint256 half = IERC20(token).balanceOf(trader) / 2;
            IERC20(token).approve(address(s), half);
            s.sell(key, half, trader);
            vm.stopPrank();
        }

        uint256 forDev = RepoVault(payable(vault)).pending();
        IClankerV5FeeEscrow e = IClankerV5FeeEscrow(ESCROW);
        uint256 forUs = e.owed(treasury, address(0)) + e.owed(treasury, WETH);
        console.log("dev wei", forDev);
        console.log("platform wei", forUs);
        assertApproxEqRel(forDev, forUs * 7, 1e15, "70 : 10");
        uint256 forHolders = ITaxDividend(IClankerV5Factory(FACTORY).dividendOf(token)).withdrawableDividendOf(trader);
        console.log("holder wei", forHolders);
        assertGt(forHolders, 0);

        vm.prank(bot);
        pad.requestPayout(i.accountId, dev);
        vm.warp(block.timestamp + 1 days);
        assertEq(pad.pay(i.repoId), forDev);
        assertEq(dev.balance, forDev);

        uint256 owedEth = e.owed(treasury, address(0));
        uint256 owedWeth = e.owed(treasury, WETH);
        uint256 ethBefore = treasury.balance;
        uint256 wethBefore = IERC20(WETH).balanceOf(treasury);
        if (owedEth != 0) e.claimFor(treasury, address(0));
        if (owedWeth != 0) e.claimFor(treasury, WETH);
        assertEq(treasury.balance - ethBefore, owedEth, "treasury got its ETH");
        assertEq(IERC20(WETH).balanceOf(treasury) - wethBefore, owedWeth, "treasury got its WETH");
    }

    function _mine(ClankRepoPad.LaunchInput memory i) internal view returns (bytes32) {
        IFactoryReads f = IFactoryReads(FACTORY);
        bytes32 h = f.launchTokenInitCodeHash(pad.previewLaunchParams(i));
        address d = f.tokenDeployer();
        address p = address(pad);
        uint256 mem;
        assembly {
            mem := mload(0x40)
        }
        for (uint256 n; n < 2_000_000; ++n) {
            bytes32 scoped = keccak256(abi.encode(p, bytes32(n)));
            uint256 a = uint256(keccak256(abi.encodePacked(bytes1(0xff), d, scoped, h)));
            assembly {
                mstore(0x40, mem)
            }
            if (uint16(a) == 0xcccc) return bytes32(n);
        }
        revert("no salt");
    }
}
