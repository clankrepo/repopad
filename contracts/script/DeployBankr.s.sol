// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {BankrRepoPad} from "../src/BankrRepoPad.sol";
import {IBankrFactory} from "../src/IBankr.sol";

/// Env: PAD_OWNER, PAD_BOT, DAILY_LIMIT, FIRST_PAYOUT_DELAY (seconds)
contract DeployBankr is Script {
    function run() external {
        require(block.chainid == 8453, "Base only");
        address owner = vm.envAddress("PAD_OWNER");
        vm.startBroadcast();
        BankrRepoPad pad = new BankrRepoPad(
            owner,
            vm.envAddress("PAD_BOT"),
            IBankrFactory(0x8cdE4Edb9A51909eef93F102f5Ce1b950769792E),
            uint32(vm.envUint("DAILY_LIMIT")),
            uint64(vm.envUint("FIRST_PAYOUT_DELAY"))
        );
        vm.stopBroadcast();
        require(pad.owner() == owner, "owner");
        console.log("BankrRepoPad", address(pad));
    }
}
