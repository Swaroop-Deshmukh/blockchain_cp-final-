// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CustodyRegistry} from "../CustodyRegistry.sol";
import {CustodianDkg} from "./CustodianDkg.sol";
import {DoubleLockRegistry} from "./DoubleLockRegistry.sol";
import {Bn254} from "./Bn254.sol";

/**
 * @title UnlockDisputes
 * @notice Fraud proofs for bad custodian unlock pieces. Every unlock piece (partial decryption + DLEQ
 *         proof) is EIP-712 signed by its custodian. If a centre receives a piece whose proof fails,
 *         it submits the piece here: the contract checks the custodian's signature, recomputes the
 *         custodian's verification key from the key-ceremony commitments, and verifies the DLEQ proof
 *         with the BN254 precompiles. A false proof slashes the custodian.
 * @dev At most 2 pieces per (exam, centre, section) may ever be disclosed here (below the 3-of-5
 *      threshold), so disputes can never be abused to publish a usable set of pieces.
 */
contract UnlockDisputes is EIP712, ReentrancyGuard {
    bytes32 public constant REASON_INVALID_PARTIAL = keccak256("INVALID_PARTIAL");
    uint8 public constant MAX_DISCLOSURES = 2;

    bytes32 public constant UNLOCK_PIECE_TYPEHASH = keccak256(
        "UnlockPiece(uint256 examId,uint16 centreIndex,uint8 sectionIndex,uint256 ux,uint256 uy,uint256 dx,uint256 dy,uint256 c,uint256 z)"
    );

    struct Piece {
        uint256 examId;
        uint16 centreIndex;
        uint8 sectionIndex;
        uint256[2] u;
        uint256[2] d;
        uint256 c;
        uint256 z;
    }

    CustodyRegistry public immutable custodyRegistry;
    CustodianDkg public immutable dkg;
    DoubleLockRegistry public immutable doubleLock;
    uint256 public immutable slashPenalty;

    mapping(uint256 => mapping(uint16 => mapping(uint8 => uint8))) public disclosures;
    mapping(uint256 => mapping(uint16 => mapping(uint8 => mapping(address => bool)))) public slashedFor;

    error NotDoubleLockExam(uint256 examId);
    error BadCustodianSignature();
    error NotCeremonyParticipant(address custodian);
    error PieceIsValid();
    error DisclosureLimitReached();
    error AlreadySlashedForPiece();

    event InvalidUnlockPieceProven(
        uint256 indexed examId,
        uint16 indexed centreIndex,
        uint8 sectionIndex,
        address indexed custodian,
        uint256 slashedAmount
    );

    constructor(
        address _custodyRegistry,
        address _dkg,
        address _doubleLock,
        uint256 _slashPenalty
    ) EIP712("PaperGuardUnlockPiece", "1") {
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        dkg = CustodianDkg(_dkg);
        doubleLock = DoubleLockRegistry(_doubleLock);
        slashPenalty = _slashPenalty;
    }

    function pieceDigest(Piece calldata p) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    UNLOCK_PIECE_TYPEHASH,
                    p.examId,
                    p.centreIndex,
                    p.sectionIndex,
                    p.u[0],
                    p.u[1],
                    p.d[0],
                    p.d[1],
                    p.c,
                    p.z
                )
            )
        );
    }

    /// @notice Read-only check a centre can run before disputing.
    function isPieceValid(Piece calldata p, address custodian) public view returns (bool) {
        DoubleLockRegistry.ExamConfig memory cfg = doubleLock.getConfig(p.examId);
        if (!cfg.configured) revert NotDoubleLockExam(p.examId);
        uint8 idx = dkg.indexOf(cfg.dkgEpoch, custodian);
        if (idx == 0) revert NotCeremonyParticipant(custodian);
        uint256[2] memory vk = dkg.verificationKey(cfg.dkgEpoch, idx);
        return Bn254.verifyDleq(vk, p.u, p.d, p.c, p.z);
    }

    function disputePiece(
        Piece calldata p,
        address custodian,
        bytes calldata custodianSignature
    ) external nonReentrant {
        if (ECDSA.recover(pieceDigest(p), custodianSignature) != custodian) revert BadCustodianSignature();
        if (isPieceValid(p, custodian)) revert PieceIsValid();
        if (slashedFor[p.examId][p.centreIndex][p.sectionIndex][custodian]) revert AlreadySlashedForPiece();
        if (disclosures[p.examId][p.centreIndex][p.sectionIndex] >= MAX_DISCLOSURES) {
            revert DisclosureLimitReached();
        }
        disclosures[p.examId][p.centreIndex][p.sectionIndex] += 1;
        slashedFor[p.examId][p.centreIndex][p.sectionIndex][custodian] = true;
        uint256 slashed = custodyRegistry.slashCustodian(custodian, slashPenalty, REASON_INVALID_PARTIAL, p.examId);
        emit InvalidUnlockPieceProven(p.examId, p.centreIndex, p.sectionIndex, custodian, slashed);
    }
}
