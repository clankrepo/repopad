// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {PonsRepoPad} from "../src/PonsRepoPad.sol";
import {IPonsFactory} from "../src/IPons.sol";

/// Env: PAD_OWNER, PAD_BOT, PAD_TREASURY, DAILY_LIMIT
contract DeployPons is Script {
    function run() external {
        require(block.chainid == 4663, "Robinhood Chain only");
        address owner = vm.envAddress("PAD_OWNER");
        vm.startBroadcast();
        PonsRepoPad pad = new PonsRepoPad(
            owner,
            vm.envAddress("PAD_BOT"),
            IPonsFactory(0x134216dE473810945cD63d6c874e7a5c42E64ced),
            vm.envAddress("PAD_TREASURY"),
            uint32(vm.envUint("DAILY_LIMIT"))
        );
        vm.stopBroadcast();
        require(pad.owner() == owner, "owner");
        console.log("PonsRepoPad", address(pad));
    }
}
