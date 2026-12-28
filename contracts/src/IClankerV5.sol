// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The parts of the Clanker v5 contracts that ClankRepo uses.
/// @dev    Taken from the ABIs in clanker-devco/clanker-sdk (src/abi/v5) and the Clanker v5 docs.
///         Rates and shares use a scale of 1e8 = 100%.
interface IClankerV5Factory {
    struct FeeSlot {
        address recipient;
        address admin;
        uint16 relativeWeightBps;
        bool isCreator;
    }

    struct TaxConfiguration {
        uint32 buyTaxRate;
        uint32 sellTaxRate;
        uint32 creatorAllocationShare;
        uint32 burnAllocationShare;
        uint32 dividendAllocationShare;
        uint32 integratorAllocationShare;
        uint256 minimumDividendHolding;
    }

    struct LaunchParams {
        address creator;
        FeeSlot[] feeSlots;
        string tokenName;
        string tokenSymbol;
        string tokenContractURI;
        bytes32 creatorSalt;
        address quoteToken;
        uint64 expectedConfigVersion;
        uint64 deadline;
        bool metadataEditable;
        string[] metadataKeys;
        string[] metadataValues;
        TaxConfiguration taxConfiguration;
        address creatorFeeRecipient;
        address integratorFeeRecipient;
        bool antiSnipeEnabled;
    }

    struct LaunchBuyParams {
        address fundingToken;
        uint256 amountIn;
        uint256 minAmountOut;
        bytes routeData;
    }

    function createLaunch(LaunchParams calldata launchParams) external payable returns (address token, bytes32 poolId);

    function createLaunchAndBuy(LaunchParams calldata launchParams, LaunchBuyParams calldata launchBuyParams)
        external
        payable
        returns (address token, bytes32 poolId, uint256 amountOut);

    function nativeLaunchFee() external view returns (uint256);
    function currentCreatorOf(address token) external view returns (address);
    function dividendOf(address token) external view returns (address);
    function announcementRegistry() external view returns (address);

    function updateTokenExtraMetadata(address token, string calldata metadataKey, string calldata metadataValue)
        external;
    function updateTokenName(address token, string calldata newName) external;
    function updateTokenContractURI(address token, string calldata newContractURI) external;
}

interface IClankerV5FeeEscrow {
    /// @notice Pays `recipient`'s whole balance in `currency` (address(0) = native ETH) to `recipient`.
    function claimFor(address recipient, address currency) external;
    function owed(address recipient, address currency) external view returns (uint256);
}

interface IClankerV5AnnouncementRegistry {
    function postAnnouncement(
        address token,
        bytes32 announcementId,
        string calldata description,
        string calldata announcementURI
    ) external;
}

interface IClankerV5FactoryPool {
    function hook() external view returns (address);
    function tickSpacing() external view returns (int24);
    function poolManager() external view returns (address);
}

/// @notice Uniswap v4 types and the PoolManager calls the tests use to trade.
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

/// @notice Clanker v5 per-token holder dividend contract (TaxDividend). From clanker-sdk src/abi/v5/TaxDividend.ts.
interface ITaxDividend {
    function withdrawDividendsFor(address holder, bool unwrapWrappedNative) external returns (bool paid);
    function withdrawableDividendOf(address holder) external view returns (uint256);
    function accumulativeDividendOf(address holder) external view returns (uint256);
    function withdrawnDividends(address holder) external view returns (uint256);
    function excludedFromDividends(address holder) external view returns (bool);
    function receiverOf(address holder) external view returns (address);
    function minimumDividendHolding() external view returns (uint256);
    function rewardToken() external view returns (address);
    function quoteToken() external view returns (address);
    function wrappedNative() external view returns (address);
    function taxToken() external view returns (address);
}

interface IWETH {
    function withdraw(uint256 amount) external;
    function balanceOf(address account) external view returns (uint256);
}
