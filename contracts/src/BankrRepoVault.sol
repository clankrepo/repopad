// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IWETH} from "./IClankerV5.sol";
import {IBankrLedger} from "./IBankr.sol";

/// @notice One per coin (a minimal clone). It is the coin's only creator-fee recipient on Bankr.
/// @dev    It has no function that hands its share to another address, so nobody can redirect the fees through it.
///         Money only leaves through {release}, which only the pad can call. ClankRepo's part never comes here:
///         Bankr pays it straight to the launchpad's payee.
contract BankrRepoVault {
    address public pad;
    IBankrLedger public ledger;
    IWETH public weth;
    bytes32 public bucket; // the coin's creator fees on Bankr's ledger
    bool public wethIsFirst;

    error AlreadyInitialized();
    error NotPad();
    error SendFailed();

    modifier onlyPad() {
        if (msg.sender != pad) revert NotPad();
        _;
    }

    function initialize(IBankrLedger ledger_, IWETH weth_) external {
        if (pad != address(0)) revert AlreadyInitialized();
        pad = msg.sender;
        ledger = ledger_;
        weth = weth_;
        // Bankr refuses a contract as fee recipient unless strangers can't claim for it
        ledger_.setClaimRestricted(true);
    }

    /// @dev The pad calls it once, right after the launch.
    function bind(bytes32 bucket_, bool wethIsFirst_) external onlyPad {
        if (bucket != 0) revert AlreadyInitialized();
        bucket = bucket_;
        wethIsFirst = wethIsFirst_;
    }

    receive() external payable {}

    /// @notice Pulls this coin's fees out of Bankr's ledger and sends everything to `to`, as ETH.
    function release(address to) external onlyPad returns (uint256 amount) {
        if (_owed() != 0) {
            bytes32[] memory buckets = new bytes32[](1);
            buckets[0] = bucket;
            address[] memory currencies = new address[](1);
            currencies[0] = address(weth);
            ledger.withdraw(buckets, currencies);
        }
        uint256 w = weth.balanceOf(address(this));
        if (w != 0) weth.withdraw(w);
        amount = address(this).balance;
        if (amount == 0) return 0;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    /// @notice What {release} would send now.
    function pending() external view returns (uint256) {
        return _owed() + weth.balanceOf(address(this)) + address(this).balance;
    }

    function _owed() internal view returns (uint256) {
        (uint256 a0, uint256 a1) = ledger.claimable(bucket, address(this));
        return (wethIsFirst ? a0 : a1) + ledger.balances(address(this), address(weth));
    }
}
