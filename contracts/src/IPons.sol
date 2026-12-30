// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The parts of the Pons v3 launch factory (Robinhood Chain) that ClankRepo uses.
/// @dev    From https://pons-labs-llc.mintlify.site/v3/launching and /v3/claiming-fees.
interface IPonsFactory {
    struct Socials {
        string twitter;
        string telegram;
        string discord;
        string website;
        string farcaster;
    }

    struct TokenParams {
        string name;
        string symbol;
        string logo;
        string description;
        Socials socials;
        address creatorFeeRecipient;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        bytes32 expectedEconomics;
        bytes32 salt;
    }

    struct LaunchedToken {
        address token;
        address curve;
        address deployer;
        address creatorFeeRecipient;
        address pairToken;
        uint256 graduationThreshold;
        uint24 poolFee;
        int24 tickSpacing;
        uint16 creatorTaxBps;
        bool buybackEnabled;
        uint8 phase;
        uint256 sweptQuote;
        uint256 sweptTokens;
        uint256 sweptAt;
        bool exists;
    }

    function launchTokenInstant(
        TokenParams calldata params,
        uint256 launchConfigId,
        address pairToken,
        uint256 devBuyQuote,
        uint256 minDevBuyOut
    ) external payable returns (address token, uint256 positionId);

    function launchFee() external view returns (uint256);
    function previewLaunchEconomics(uint256 launchConfigId, address pairToken) external view returns (bytes32);
    function getLaunchedToken(address token) external view returns (LaunchedToken memory);
    function hookOf(address token) external view returns (address);
    function poolManager() external view returns (address);
    function feeEscrow() external view returns (address);
}

/// @notice Creator fees are credited here when Pons sweeps a pool, on its own schedule.
interface IPonsEscrow {
    function balanceOf(address recipient) external view returns (uint256);
    function claim() external;
}
