// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title MerkleVerifier
 * @notice Verifies OpenZeppelin StandardMerkleTree proofs and PaperGuard commitment-Merkle proofs.
 */
contract MerkleVerifier {
    function verifyLeaf(
        bytes32[] calldata proof,
        bytes32 root,
        bytes32 leaf
    ) external pure returns (bool) {
        return MerkleProof.verifyCalldata(proof, root, leaf);
    }

    function verifyCommitmentLeaf(
        bytes32[] calldata proof,
        bytes32 root,
        uint256 centreIndex,
        uint256 sectionIndex,
        bytes32[] calldata commitments
    ) external pure returns (bool) {
        bytes32 leaf = keccak256(
            bytes.concat(keccak256(abi.encode(centreIndex, sectionIndex, commitments)))
        );
        return MerkleProof.verifyCalldata(proof, root, leaf);
    }
}
