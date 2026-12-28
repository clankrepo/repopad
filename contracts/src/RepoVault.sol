// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IClankerV5FeeEscrow, IWETH} from "./IClankerV5.sol";

/// @notice One per coin (a minimal clone). It is the coin's Clanker creator and creator-fee recipient.
/// @dev    It has no function that calls the Clanker factory, so nobody can move the creator rights or redirect
///         the fees. Money only leaves through {release}, which only the pad can call.
contract RepoVault {
    address public pad;
    IClankerV5FeeEscrow public escrow;
    IWETH public weth;

    error AlreadyInitialized();
    error NotPad();
    error SendFailed();

    function initialize(IClankerV5FeeEscrow escrow_, IWETH weth_) external {
        if (pad != address(0)) revert AlreadyInitialized();
        pad = msg.sender;
        escrow = escrow_;
        weth = weth_;
    }

    receive() external payable {}

    /// @notice Pulls this coin's fees out of the Clanker escrow and sends everything to `to`.
    function release(address to) external returns (uint256 amount) {
        if (msg.sender != pad) revert NotPad();
        if (escrow.owed(address(this), address(0)) != 0) escrow.claimFor(address(this), address(0));
        if (escrow.owed(address(this), address(weth)) != 0) escrow.claimFor(address(this), address(weth));
        uint256 w = weth.balanceOf(address(this));
        if (w != 0) weth.withdraw(w);
        amount = address(this).balance;
        if (amount == 0) return 0;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    function pending() external view returns (uint256) {
        return escrow.owed(address(this), address(0)) + escrow.owed(address(this), address(weth))
            + weth.balanceOf(address(this)) + address(this).balance;
    }
}
