// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title AuditLog
 * @notice Gas-efficient rolling hash accumulator and event stream for batched session,
 *         print, and custody logs.
 * @dev Stores only one bytes32 accumulator and one uint64 counter per (examId, logType).
 */
contract AuditLog is AccessControl {
    bytes32 public constant LOGGER_ROLE = keccak256("LOGGER_ROLE");

    uint8 public constant LOG_TYPE_SESSION = 0;
    uint8 public constant LOG_TYPE_PRINT = 1;
    uint8 public constant LOG_TYPE_CUSTODY = 2;

    mapping(uint256 => mapping(uint8 => bytes32)) public accumulators;
    mapping(uint256 => mapping(uint8 => uint64)) public batchCounts;

    error ZeroAddress();
    error ZeroHash();
    error ZeroItemCount();
    error InvalidLogType(uint8 logType);

    event BatchAnchored(
        uint256 indexed examId,
        uint8 indexed logType,
        uint64 indexed batchIndex,
        bytes32 batchMerkleRoot,
        bytes32 newAccumulator,
        uint32 itemCount,
        address logger
    );

    constructor(address admin) {
        if (admin == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(LOGGER_ROLE, admin);
    }

    /**
     * @notice Anchors a batch Merkle root (session/print/custody logs) into the rolling hash accumulator.
     */
    function anchorBatch(
        uint256 examId,
        uint8 logType,
        bytes32 batchMerkleRoot,
        uint32 itemCount
    ) external onlyRole(LOGGER_ROLE) returns (bytes32 newAccumulator, uint64 batchIndex) {
        if (logType > LOG_TYPE_CUSTODY) revert InvalidLogType(logType);
        if (batchMerkleRoot == bytes32(0)) revert ZeroHash();
        if (itemCount == 0) revert ZeroItemCount();

        bytes32 prev = accumulators[examId][logType];
        newAccumulator = keccak256(
            abi.encodePacked(prev, batchMerkleRoot, itemCount, block.timestamp)
        );
        accumulators[examId][logType] = newAccumulator;

        batchIndex = batchCounts[examId][logType] + 1;
        batchCounts[examId][logType] = batchIndex;

        emit BatchAnchored(
            examId,
            logType,
            batchIndex,
            batchMerkleRoot,
            newAccumulator,
            itemCount,
            msg.sender
        );
    }
}
