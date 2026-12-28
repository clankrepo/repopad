// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ClankRepoPad} from "../src/ClankRepoPad.sol";
import {IClankerV5Factory, IClankerV5FeeEscrow, IWETH} from "../src/IClankerV5.sol";

/// Env: PAD_OWNER, PAD_BOT, PAD_TREASURY, DAILY_LIMIT
contract Deploy is Script {
    function run() external {
        require(block.chainid == 8453, "Base only");
        vm.startBroadcast();
        ClankRepoPad pad = new ClankRepoPad(
            vm.envAddress("PAD_OWNER"),
            vm.envAddress("PAD_BOT"),
            IClankerV5Factory(0x572e88D3cD7f23E4241EB6ceDD96667271bF09A0),
            IClankerV5FeeEscrow(0x5dd237d1f716C65426CCd2FAe82B95109825FA61),
            IWETH(0x4200000000000000000000000000000000000006),
            vm.envAddress("PAD_TREASURY"),
            uint32(vm.envUint("DAILY_LIMIT"))
        );
        vm.stopBroadcast();
        console.log("ClankRepoPad", address(pad));
    }
}
