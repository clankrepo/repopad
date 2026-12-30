// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @dev The parts of Bankr's launch contracts ClankRepo uses. https://docs.bankr.bot/token-launching/launch-sdk/overview
interface IBankrFactory {
    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    function ledger() external view returns (address);
    function weth() external view returns (address);
    function poolManager() external view returns (address);
    function launcherOf(address token) external view returns (address);
    function poolOf(address token) external view returns (bytes32 poolId, PoolKey memory key);
}

interface IBankrLedger {
    /// @dev Restricted: only the account itself may have its fees settled or paid out.
    function setClaimRestricted(bool restricted) external;
    /// @dev Settles the caller's share of `buckets`, then pays the caller its balance in each of `currencies`.
    function withdraw(bytes32[] calldata buckets, address[] calldata currencies) external;
    function claimable(bytes32 bucket, address account) external view returns (uint256 amount0, uint256 amount1);
    function balances(address account, address currency) external view returns (uint256);
    /// @dev How many fee recipients a coin has, and one's part of the creator side.
    function creatorCount(bytes32 bucket) external view returns (uint256);
    function creatorShareOf(bytes32 bucket, address account) external view returns (uint256);
}
