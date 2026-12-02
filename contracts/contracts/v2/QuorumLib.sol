// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title QuorumLib
 * @notice Counts distinct members of a fixed 3-member set (auditors, grievance committee) who signed an
 *         EIP-712 digest. Non-members, duplicates and malformed signatures are ignored, never counted.
 */
library QuorumLib {
    function countSigners(
        bytes32 digest,
        address[3] storage members,
        bytes[] calldata signatures
    ) internal view returns (uint8 count) {
        bool[3] memory used = [false, false, false];
        for (uint256 i = 0; i < signatures.length; i++) {
            (address signer, ECDSA.RecoverError err, bytes32 errArg) = ECDSA.tryRecover(digest, signatures[i]);
            if (err != ECDSA.RecoverError.NoError || errArg != bytes32(0)) continue;
            for (uint8 m = 0; m < 3; m++) {
                if (!used[m] && members[m] == signer) {
                    used[m] = true;
                    count++;
                    break;
                }
            }
        }
    }
}
