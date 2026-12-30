// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPonsEscrow} from "./IPons.sol";

/// @notice One per coin (a minimal clone). It is the coin's Pons creator-fee recipient.
/// @dev    It has no function that calls the Pons factory, so nobody can redirect the fees through it. Money only
///         leaves through the pad. Pons has no platform share, so ClankRepo's part is split off here.
contract PonsRepoVault {
    uint256 public constant PLATFORM_BPS = 1_000; // the rest is the repo owner's

    address public pad;
    IPonsEscrow public escrow;
    uint256 internal _split; // already the owner's: the platform's part of it has been taken

    error AlreadyInitialized();
    error NotPad();
    error SendFailed();

    modifier onlyPad() {
        if (msg.sender != pad) revert NotPad();
        _;
    }

    function initialize(IPonsEscrow escrow_) external {
        if (pad != address(0)) revert AlreadyInitialized();
        pad = msg.sender;
        escrow = escrow_;
    }

    receive() external payable {}

    /// @notice Pulls this coin's fees out of the Pons escrow and sends the platform's part to the pad.
    function collect() public onlyPad returns (uint256 platform) {
        if (escrow.balanceOf(address(this)) != 0) escrow.claim();
        uint256 fresh = address(this).balance - _split;
        platform = fresh * PLATFORM_BPS / 10_000;
        _split += fresh - platform;
        if (platform != 0) _send(pad, platform);
    }

    /// @notice Sends the owner's whole part to `to`.
    function release(address to) external onlyPad returns (uint256 amount) {
        collect();
        amount = _split;
        _split = 0;
        if (amount != 0) _send(to, amount);
    }

    /// @notice What {release} would send now. Fees Pons hasn't swept yet aren't counted.
    function pending() external view returns (uint256) {
        uint256 fresh = escrow.balanceOf(address(this)) + address(this).balance - _split;
        return _split + fresh - fresh * PLATFORM_BPS / 10_000;
    }

    function _send(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}
