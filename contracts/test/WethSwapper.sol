// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager, IWETH, PoolKey, SwapParams} from "../src/IClankerV5.sol";

/// @dev For local forks: buys a coin whose Uniswap v4 pool is paired with WETH, whichever side the coin is on.
contract WethSwapper {
    IPoolManager immutable pm;
    address immutable weth;

    constructor(IPoolManager p, address w) {
        pm = p;
        weth = w;
    }

    function buy(PoolKey memory key, address to) external payable {
        (bool ok,) = weth.call{value: msg.value}(abi.encodeWithSignature("deposit()"));
        require(ok);
        pm.unlock(abi.encode(key, msg.value, to));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm));
        (PoolKey memory key, uint256 a, address to) = abi.decode(data, (PoolKey, uint256, address));
        bool first = key.currency0 == weth;
        int256 d = pm.swap(
            key, SwapParams(first, -int256(a), first ? 4295128740 : 1461446703485210103287273052203988822378723970341), ""
        );
        _settle(key.currency0, int128(d >> 128), to);
        _settle(key.currency1, int128(d), to);
        return "";
    }

    function _settle(address c, int128 d, address to) internal {
        if (d > 0) pm.take(c, to, uint128(d));
        if (d >= 0) return;
        pm.sync(c);
        IERC20(c).transfer(address(pm), uint128(-d));
        pm.settle();
    }
}
