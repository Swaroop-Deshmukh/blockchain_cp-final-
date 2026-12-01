// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CustodyRegistry} from "./CustodyRegistry.sol";
import {ExamRegistry} from "./ExamRegistry.sol";

/**
 * @title ExamRelease
 * @notice Coordinates threshold custodian approvals (3 of 5) during the release window,
 *         per-delivery hash anchoring, emergency abort (4 of 5), and slashing.
 * @dev Never stores or emits shares, AES keys, or plaintext.
 */
contract ExamRelease is AccessControl, ReentrancyGuard {
    uint8 public constant CUSTODIAN_COUNT = 5;
    uint8 public constant RELEASE_THRESHOLD = 3;
    uint8 public constant ABORT_THRESHOLD = 4;

    bytes32 public constant REASON_APPROVED_NO_DELIVERY = keccak256("APPROVED_NO_DELIVERY");
    bytes32 public constant REASON_NEVER_APPROVED = keccak256("NEVER_APPROVED");

    ExamRegistry public immutable examRegistry;
    CustodyRegistry public immutable custodyRegistry;
    uint256 public immutable slashPenalty;

    mapping(uint256 => mapping(address => bool)) public hasApproved;
    mapping(uint256 => uint8) public approvalCount;
    mapping(uint256 => mapping(address => mapping(uint16 => bytes32))) public deliveryHashes;
    mapping(uint256 => mapping(address => uint16)) public deliveryCountByCustodian;
    mapping(uint256 => mapping(address => bool)) public hasVotedAbort;
    mapping(uint256 => uint8) public abortVoteCount;
    mapping(uint256 => mapping(address => bool)) public slashedForExam;

    error ZeroAddress();
    error ZeroAmount();
    error ZeroHash();
    error NotEligibleCustodian(address account);
    error NotRegisteredCustodian(address account);
    error InvalidExamState(ExamRegistry.LifecycleState state);
    error ReleaseWindowNotStarted(uint256 nowTs, uint64 start);
    error ReleaseWindowClosed(uint256 nowTs, uint64 end);
    error ReleaseWindowStillOpen(uint256 nowTs, uint64 end);
    error AlreadyApproved(uint256 examId, address custodian);
    error NotApproved(uint256 examId, address custodian);
    error InvalidCentreIndex(uint16 centreIndex, uint8 centreCount);
    error DeliveryAlreadyRecorded(uint256 examId, address custodian, uint16 centreIndex);
    error AlreadyVotedAbort(uint256 examId, address custodian);
    error AlreadySlashedForExam(uint256 examId, address custodian);
    error CustodianCompliant(uint256 examId, address custodian);

    event ReleaseApproved(
        uint256 indexed examId,
        address indexed custodian,
        uint8 newApprovalCount,
        uint256 timestamp
    );
    event DeliveryRecorded(
        uint256 indexed examId,
        address indexed custodian,
        uint16 indexed centreIndex,
        bytes32 deliveryHash
    );
    event EmergencyAbortVoteCast(
        uint256 indexed examId,
        address indexed custodian,
        uint8 newAbortCount
    );
    event EmergencyAborted(uint256 indexed examId, uint8 finalAbortCount);
    event CustodianSlashedForExam(
        uint256 indexed examId,
        address indexed custodian,
        bytes32 reasonCode,
        uint256 slashedAmount
    );

    constructor(
        address admin,
        address _examRegistry,
        address _custodyRegistry,
        uint256 _slashPenalty
    ) {
        if (admin == address(0) || _examRegistry == address(0) || _custodyRegistry == address(0)) {
            revert ZeroAddress();
        }
        if (_slashPenalty == 0) revert ZeroAmount();

        examRegistry = ExamRegistry(_examRegistry);
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        slashPenalty = _slashPenalty;

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /**
     * @notice Approves release for an exam strictly inside [releaseWindowStart, releaseWindowEnd].
     * @dev When the 3rd custodian approves, ExamRegistry transitions WindowOpen -> Released.
     */
    function approveRelease(uint256 examId) external nonReentrant {
        if (!custodyRegistry.isEligibleCustodian(msg.sender)) {
            revert NotEligibleCustodian(msg.sender);
        }

        ExamRegistry.Exam memory exam = examRegistry.getExam(examId);
        if (
            exam.state != ExamRegistry.LifecycleState.WindowOpen &&
            exam.state != ExamRegistry.LifecycleState.Released
        ) {
            revert InvalidExamState(exam.state);
        }
        if (block.timestamp < exam.releaseWindowStart) {
            revert ReleaseWindowNotStarted(block.timestamp, exam.releaseWindowStart);
        }
        if (block.timestamp > exam.releaseWindowEnd) {
            revert ReleaseWindowClosed(block.timestamp, exam.releaseWindowEnd);
        }
        if (hasApproved[examId][msg.sender]) {
            revert AlreadyApproved(examId, msg.sender);
        }

        hasApproved[examId][msg.sender] = true;
        uint8 nextCount = approvalCount[examId] + 1;
        approvalCount[examId] = nextCount;

        emit ReleaseApproved(examId, msg.sender, nextCount, block.timestamp);

        if (
            nextCount >= RELEASE_THRESHOLD &&
            exam.state == ExamRegistry.LifecycleState.WindowOpen
        ) {
            examRegistry.setReleased(examId);
        }
    }

    /**
     * @notice Anchors the keccak256 hash of an encrypted share delivery for a target centre.
     */
    function recordDelivery(
        uint256 examId,
        uint16 centreIndex,
        bytes32 deliveryHash
    ) external nonReentrant {
        if (!custodyRegistry.isEligibleCustodian(msg.sender)) {
            revert NotEligibleCustodian(msg.sender);
        }
        if (deliveryHash == bytes32(0)) revert ZeroHash();
        if (!hasApproved[examId][msg.sender]) revert NotApproved(examId, msg.sender);

        ExamRegistry.Exam memory exam = examRegistry.getExam(examId);
        if (
            exam.state != ExamRegistry.LifecycleState.WindowOpen &&
            exam.state != ExamRegistry.LifecycleState.Released
        ) {
            revert InvalidExamState(exam.state);
        }
        if (block.timestamp > exam.releaseWindowEnd) {
            revert ReleaseWindowClosed(block.timestamp, exam.releaseWindowEnd);
        }
        if (centreIndex >= exam.centreCount) {
            revert InvalidCentreIndex(centreIndex, exam.centreCount);
        }
        if (deliveryHashes[examId][msg.sender][centreIndex] != bytes32(0)) {
            revert DeliveryAlreadyRecorded(examId, msg.sender, centreIndex);
        }

        deliveryHashes[examId][msg.sender][centreIndex] = deliveryHash;
        deliveryCountByCustodian[examId][msg.sender] += 1;

        emit DeliveryRecorded(examId, msg.sender, centreIndex, deliveryHash);
    }

    /**
     * @notice Slashes a custodian after the release window closes if it either:
     *         (1) approved release but failed to record deliveries for all centres, or
     *         (2) never approved inside the release window.
     */
    function slashNonDelivery(uint256 examId, address custodian) external nonReentrant {
        if (!custodyRegistry.isRegisteredCustodian(custodian)) {
            revert NotRegisteredCustodian(custodian);
        }
        if (slashedForExam[examId][custodian]) revert AlreadySlashedForExam(examId, custodian);

        ExamRegistry.Exam memory exam = examRegistry.getExam(examId);
        if (
            exam.state == ExamRegistry.LifecycleState.Draft ||
            exam.state == ExamRegistry.LifecycleState.Aborted
        ) {
            revert InvalidExamState(exam.state);
        }
        if (block.timestamp <= exam.releaseWindowEnd) {
            revert ReleaseWindowStillOpen(block.timestamp, exam.releaseWindowEnd);
        }

        bool approved = hasApproved[examId][custodian];
        uint16 deliveries = deliveryCountByCustodian[examId][custodian];

        bytes32 reason = REASON_NEVER_APPROVED;
        if (approved) {
            if (deliveries >= exam.centreCount) {
                revert CustodianCompliant(examId, custodian);
            }
            reason = REASON_APPROVED_NO_DELIVERY;
        }

        slashedForExam[examId][custodian] = true;
        uint256 slashed = custodyRegistry.slashCustodian(custodian, slashPenalty, reason, examId);

        emit CustodianSlashedForExam(examId, custodian, reason, slashed);
    }

    /**
     * @notice Casts an emergency abort vote. Reaches abort at 4 of 5 custodians.
     */
    function voteEmergencyAbort(uint256 examId) external nonReentrant {
        if (!custodyRegistry.isEligibleCustodian(msg.sender)) {
            revert NotEligibleCustodian(msg.sender);
        }

        ExamRegistry.Exam memory exam = examRegistry.getExam(examId);
        if (
            exam.state != ExamRegistry.LifecycleState.Locked &&
            exam.state != ExamRegistry.LifecycleState.WindowOpen &&
            exam.state != ExamRegistry.LifecycleState.Released &&
            exam.state != ExamRegistry.LifecycleState.Running
        ) {
            revert InvalidExamState(exam.state);
        }
        if (hasVotedAbort[examId][msg.sender]) revert AlreadyVotedAbort(examId, msg.sender);

        hasVotedAbort[examId][msg.sender] = true;
        uint8 nextAbortCount = abortVoteCount[examId] + 1;
        abortVoteCount[examId] = nextAbortCount;

        emit EmergencyAbortVoteCast(examId, msg.sender, nextAbortCount);

        if (nextAbortCount >= ABORT_THRESHOLD) {
            examRegistry.setAborted(examId);
            emit EmergencyAborted(examId, nextAbortCount);
        }
    }
}
