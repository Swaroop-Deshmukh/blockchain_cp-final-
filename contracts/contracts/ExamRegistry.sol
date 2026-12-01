// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {CustodyRegistry} from "./CustodyRegistry.sol";

/**
 * @title ExamRegistry
 * @notice Anchors exam schedules, paper hashes, immutable pre-distribution codeword Merkle roots,
 *         Feldman commitment Merkle roots, and the exam lifecycle state machine.
 * @dev No key, share, or plaintext exam payload is ever stored or emitted.
 */
contract ExamRegistry is AccessControl {
    bytes32 public constant BOARD_ADMIN_ROLE = keccak256("BOARD_ADMIN_ROLE");
    bytes32 public constant AUDITOR_ROLE = keccak256("AUDITOR_ROLE");
    bytes32 public constant LIFECYCLE_ROLE = keccak256("LIFECYCLE_ROLE");

    enum LifecycleState {
        Draft,
        Locked,
        WindowOpen,
        Released,
        Running,
        Closed,
        Aborted,
        Audited
    }

    struct Exam {
        bytes32 paperHash;
        bytes32 commitmentMerkleRoot;
        bytes32 variantMerkleRoot;
        bytes32 codewordMerkleRoot;
        uint64 releaseWindowStart;
        uint64 releaseWindowEnd;
        uint64 startTime;
        uint64 endTime;
        uint8 sectionCount;
        uint8 centreCount;
        LifecycleState state;
        bool exists;
        bool codewordRootCommitted;
        bytes32 tracingReferenceHash;
    }

    CustodyRegistry public immutable custodyRegistry;
    mapping(uint256 => Exam) private exams;
    mapping(uint256 => mapping(uint8 => bytes32)) public sectionVerificationDigests;

    error ZeroAddress();
    error ZeroHash();
    error InvalidSchedule();
    error InvalidSectionCount(uint8 sectionCount);
    error InvalidCentreCount(uint8 centreCount);
    error InvalidSectionIndex(uint8 sectionIndex);
    error ExamAlreadyExists(uint256 examId);
    error ExamNotFound(uint256 examId);
    error InvalidState(LifecycleState actual, LifecycleState expected);
    error InvalidStateForAction(LifecycleState actual);
    error CodewordRootAlreadyCommitted();
    error CodewordRootNotCommitted();
    error CommitmentsNotSet();
    error ReleaseWindowNotStarted(uint256 nowTs, uint64 windowStart);
    error ReleaseWindowExpired(uint256 nowTs, uint64 windowEnd);
    error ExamNotStarted(uint256 nowTs, uint64 startTime);
    error ExamNotEnded(uint256 nowTs, uint64 endTime);
    error ExamAlreadyEnded(uint256 nowTs, uint64 endTime);

    event ExamCreated(
        uint256 indexed examId,
        bytes32 paperHash,
        uint8 sectionCount,
        uint8 centreCount,
        uint64 releaseWindowStart,
        uint64 releaseWindowEnd,
        uint64 startTime,
        uint64 endTime
    );
    event CodewordRootCommitted(uint256 indexed examId, bytes32 codewordMerkleRoot);
    event ExamCommitmentsSet(
        uint256 indexed examId,
        bytes32 commitmentMerkleRoot,
        bytes32 variantMerkleRoot
    );
    event ExamLocked(uint256 indexed examId);
    event ReleaseWindowOpened(uint256 indexed examId, uint256 timestamp);
    event ExamReleased(uint256 indexed examId, uint256 timestamp);
    event ExamStarted(uint256 indexed examId, uint256 timestamp);
    event ExamClosed(uint256 indexed examId, uint256 timestamp);
    event ExamAborted(uint256 indexed examId, uint256 timestamp);
    event PostExamVerificationPublished(
        uint256 indexed examId,
        uint8 indexed sectionIndex,
        bytes32 sectionVerificationDigest,
        bytes32 tracingReferenceHash
    );
    event ExamAudited(uint256 indexed examId, address indexed auditor);

    constructor(address admin, address _custodyRegistry) {
        if (admin == address(0) || _custodyRegistry == address(0)) revert ZeroAddress();
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(BOARD_ADMIN_ROLE, admin);
    }

    /**
     * @notice Creates a new exam in Draft state.
     */
    function createExam(
        uint256 examId,
        bytes32 paperHash,
        uint8 sectionCount,
        uint8 centreCount,
        uint64 releaseWindowStart,
        uint64 releaseWindowEnd,
        uint64 startTime,
        uint64 endTime
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        if (exams[examId].exists) revert ExamAlreadyExists(examId);
        if (paperHash == bytes32(0)) revert ZeroHash();
        if (sectionCount < 1 || sectionCount > 2) revert InvalidSectionCount(sectionCount);
        if (centreCount == 0) revert InvalidCentreCount(centreCount);
        if (
            releaseWindowStart >= releaseWindowEnd ||
            releaseWindowEnd > startTime ||
            startTime >= endTime
        ) {
            revert InvalidSchedule();
        }

        exams[examId] = Exam({
            paperHash: paperHash,
            commitmentMerkleRoot: bytes32(0),
            variantMerkleRoot: bytes32(0),
            codewordMerkleRoot: bytes32(0),
            releaseWindowStart: releaseWindowStart,
            releaseWindowEnd: releaseWindowEnd,
            startTime: startTime,
            endTime: endTime,
            sectionCount: sectionCount,
            centreCount: centreCount,
            state: LifecycleState.Draft,
            exists: true,
            codewordRootCommitted: false,
            tracingReferenceHash: bytes32(0)
        });

        emit ExamCreated(
            examId,
            paperHash,
            sectionCount,
            centreCount,
            releaseWindowStart,
            releaseWindowEnd,
            startTime,
            endTime
        );
    }

    /**
     * @notice Commits the (centre/seat, codeword) Merkle root BEFORE distribution.
     * @dev Immutable once committed; any subsequent call reverts.
     */
    function commitCodewordRoot(
        uint256 examId,
        bytes32 codewordMerkleRoot
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.codewordRootCommitted) revert CodewordRootAlreadyCommitted();
        if (exam.state != LifecycleState.Draft) {
            revert InvalidState(exam.state, LifecycleState.Draft);
        }
        if (codewordMerkleRoot == bytes32(0)) revert ZeroHash();

        exam.codewordMerkleRoot = codewordMerkleRoot;
        exam.codewordRootCommitted = true;

        emit CodewordRootCommitted(examId, codewordMerkleRoot);
    }

    /**
     * @notice Sets the Feldman share commitment Merkle root and variant Merkle root while in Draft.
     */
    function setExamCommitments(
        uint256 examId,
        bytes32 commitmentMerkleRoot,
        bytes32 variantMerkleRoot
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Draft) {
            revert InvalidState(exam.state, LifecycleState.Draft);
        }
        if (commitmentMerkleRoot == bytes32(0) || variantMerkleRoot == bytes32(0)) revert ZeroHash();

        exam.commitmentMerkleRoot = commitmentMerkleRoot;
        exam.variantMerkleRoot = variantMerkleRoot;

        emit ExamCommitmentsSet(examId, commitmentMerkleRoot, variantMerkleRoot);
    }

    /**
     * @notice Locks the exam after verifying roots and codeword commitment are present.
     */
    function lockExam(uint256 examId) external onlyRole(BOARD_ADMIN_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Draft) {
            revert InvalidState(exam.state, LifecycleState.Draft);
        }
        if (!exam.codewordRootCommitted) revert CodewordRootNotCommitted();
        if (exam.commitmentMerkleRoot == bytes32(0) || exam.variantMerkleRoot == bytes32(0)) {
            revert CommitmentsNotSet();
        }

        exam.state = LifecycleState.Locked;
        emit ExamLocked(examId);
        custodyRegistry.incrementActiveLock();
    }

    /**
     * @notice Transitions a Locked exam to WindowOpen once the release window starts.
     */
    function openReleaseWindow(uint256 examId) external {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Locked) {
            revert InvalidState(exam.state, LifecycleState.Locked);
        }
        if (block.timestamp < exam.releaseWindowStart) {
            revert ReleaseWindowNotStarted(block.timestamp, exam.releaseWindowStart);
        }
        if (block.timestamp > exam.releaseWindowEnd) {
            revert ReleaseWindowExpired(block.timestamp, exam.releaseWindowEnd);
        }

        exam.state = LifecycleState.WindowOpen;
        emit ReleaseWindowOpened(examId, block.timestamp);
    }

    /**
     * @notice Transitions WindowOpen -> Released when custodian threshold is met inside the window.
     */
    function setReleased(uint256 examId) external onlyRole(LIFECYCLE_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.WindowOpen) {
            revert InvalidState(exam.state, LifecycleState.WindowOpen);
        }
        if (block.timestamp < exam.releaseWindowStart) {
            revert ReleaseWindowNotStarted(block.timestamp, exam.releaseWindowStart);
        }
        if (block.timestamp > exam.releaseWindowEnd) {
            revert ReleaseWindowExpired(block.timestamp, exam.releaseWindowEnd);
        }

        exam.state = LifecycleState.Released;
        emit ExamReleased(examId, block.timestamp);
    }

    /**
     * @notice Transitions Released -> Running once exam startTime is reached.
     */
    function startExam(uint256 examId) external onlyRole(BOARD_ADMIN_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Released) {
            revert InvalidState(exam.state, LifecycleState.Released);
        }
        if (block.timestamp < exam.startTime) {
            revert ExamNotStarted(block.timestamp, exam.startTime);
        }
        if (block.timestamp >= exam.endTime) {
            revert ExamAlreadyEnded(block.timestamp, exam.endTime);
        }

        exam.state = LifecycleState.Running;
        emit ExamStarted(examId, block.timestamp);
    }

    /**
     * @notice Closes an exam once endTime has elapsed and releases the active-exam stake lock.
     */
    function closeExam(uint256 examId) external {
        Exam storage exam = _getExamStorage(examId);
        if (
            exam.state != LifecycleState.Running &&
            exam.state != LifecycleState.Released &&
            exam.state != LifecycleState.WindowOpen &&
            exam.state != LifecycleState.Locked
        ) {
            revert InvalidStateForAction(exam.state);
        }
        if (block.timestamp < exam.endTime) {
            revert ExamNotEnded(block.timestamp, exam.endTime);
        }

        exam.state = LifecycleState.Closed;
        emit ExamClosed(examId, block.timestamp);
        custodyRegistry.decrementActiveLock();
    }

    /**
     * @notice Aborts an active exam when 4 of 5 custodians trigger emergency abort.
     */
    function setAborted(uint256 examId) external onlyRole(LIFECYCLE_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (
            exam.state != LifecycleState.Locked &&
            exam.state != LifecycleState.WindowOpen &&
            exam.state != LifecycleState.Released &&
            exam.state != LifecycleState.Running
        ) {
            revert InvalidStateForAction(exam.state);
        }

        exam.state = LifecycleState.Aborted;
        emit ExamAborted(examId, block.timestamp);
        custodyRegistry.decrementActiveLock();
    }

    /**
     * @notice Publishes cryptographic verification digests for a section key bundle and tracing
     *         reference strictly AFTER the exam has closed (no raw keys stored on-chain).
     */
    function publishPostExamVerification(
        uint256 examId,
        uint8 sectionIndex,
        bytes32 sectionVerificationDigest,
        bytes32 tracingReferenceHash
    ) external {
        if (!hasRole(BOARD_ADMIN_ROLE, msg.sender) && !hasRole(AUDITOR_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, AUDITOR_ROLE);
        }
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Closed) {
            revert InvalidState(exam.state, LifecycleState.Closed);
        }
        if (block.timestamp < exam.endTime) {
            revert ExamNotEnded(block.timestamp, exam.endTime);
        }
        if (sectionIndex >= exam.sectionCount) revert InvalidSectionIndex(sectionIndex);
        if (sectionVerificationDigest == bytes32(0) || tracingReferenceHash == bytes32(0)) {
            revert ZeroHash();
        }

        sectionVerificationDigests[examId][sectionIndex] = sectionVerificationDigest;
        exam.tracingReferenceHash = tracingReferenceHash;

        emit PostExamVerificationPublished(
            examId,
            sectionIndex,
            sectionVerificationDigest,
            tracingReferenceHash
        );
    }

    /**
     * @notice Finalizes post-exam audit state.
     */
    function markAudited(uint256 examId) external onlyRole(AUDITOR_ROLE) {
        Exam storage exam = _getExamStorage(examId);
        if (exam.state != LifecycleState.Closed) {
            revert InvalidState(exam.state, LifecycleState.Closed);
        }

        exam.state = LifecycleState.Audited;
        emit ExamAudited(examId, msg.sender);
    }

    function getExam(uint256 examId) external view returns (Exam memory) {
        return _getExamStorage(examId);
    }

    function _getExamStorage(uint256 examId) private view returns (Exam storage exam) {
        exam = exams[examId];
        if (!exam.exists) revert ExamNotFound(examId);
    }
}
