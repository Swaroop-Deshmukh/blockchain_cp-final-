// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CustodyRegistry} from "../CustodyRegistry.sol";
import {ExamRegistry} from "../ExamRegistry.sol";
import {DoubleLockRegistry} from "./DoubleLockRegistry.sol";
import {QuorumLib} from "./QuorumLib.sol";

/**
 * @title LeakBounty
 * @notice Centre security deposits + whistleblower bounty for leaked v2 papers.
 *
 *  1. commitLeak     — anyone (usually via the board's gas-paying relay) commits
 *                      keccak256(abi.encode(examId, leakDigest, salt, reporter)). The block timestamp
 *                      becomes on-chain proof of WHEN the leak existed. The leak text never goes on-chain.
 *  2. revealLeak     — reporter (Report Key) reveals digest + salt and the hash of the evidence blob
 *                      (leak file encrypted to the auditors).
 *  3. attestTrace    — 2 of 3 auditors sign the trace result; the accused seat must be a leaf of the
 *                      codeword root committed on ExamRegistry BEFORE distribution (anti-framing).
 *  4. challenge      — accused centre may challenge within the window (posting a bond);
 *                      resolveChallenge by 2 of 3 Grievance Committee members.
 *  5. finalize       — permissionless after the window: slash deposit, assign reward.
 *  6. claimReward    — reporter signs with the Report Key to choose where the reward is paid.
 *
 * Responsibility by commit time (see docs/design-v2-doublelock-bounty.md §5.3):
 *   before release time → no centre could have opened it → BreachAlert, reward from pool, no slash
 *   release … start     → centre staff → full deposit slashed
 *   start … end         → seat at that centre → partial slash
 *   after end           → not a leak (rejected)
 * The reward is always <= the slash, so self-reporting always loses money.
 */
contract LeakBounty is AccessControl, EIP712, ReentrancyGuard {
    enum State {
        None,
        Committed,
        Revealed,
        Attested,
        Challenged,
        Finalized,
        Rejected,
        Duplicate
    }

    enum Phase {
        None,
        PreRelease,
        PreStart,
        DuringExam
    }

    struct Params {
        uint256 centreBond;
        uint256 slashDuringExam;
        uint256 rewardPreRelease;
        uint256 rewardPreStart;
        uint256 rewardDuringExam;
        uint256 challengeBond;
        uint64 challengeWindow;
        uint16 poolShareBps;
    }

    struct Report {
        uint256 examId;
        bytes32 commitment;
        uint64 committedAt;
        State state;
        Phase phase;
        address reporter;
        bytes32 leakDigest;
        bytes32 evidenceHash;
        uint16 centreIndex;
        bytes32 seatHash;
        bytes32 codewordDigest;
        uint32 scoreMilli;
        uint64 challengeDeadline;
        bool challengeUpheld;
        address challenger;
        uint256 reward;
        bool rewardClaimed;
    }

    struct TraceClaim {
        uint256 reportId;
        uint16 centreIndex;
        bytes32 seatHash;
        bytes32 codewordDigest;
        uint32 scoreMilli;
    }

    bytes32 public constant REVEAL_TYPEHASH =
        keccak256("Reveal(uint256 reportId,bytes32 leakDigest,bytes32 evidenceHash)");
    bytes32 public constant TRACE_TYPEHASH = keccak256(
        "TraceClaim(uint256 reportId,uint16 centreIndex,bytes32 seatHash,bytes32 codewordDigest,uint32 scoreMilli)"
    );
    bytes32 public constant REJECTION_TYPEHASH = keccak256("Rejection(uint256 reportId,bool fake)");
    bytes32 public constant RULING_TYPEHASH = keccak256("Ruling(uint256 reportId,bool upheld)");
    bytes32 public constant CLAIM_TYPEHASH = keccak256("Claim(uint256 reportId,address payTo)");

    uint8 public constant QUORUM = 2;

    ExamRegistry public immutable examRegistry;
    CustodyRegistry public immutable custodyRegistry;
    DoubleLockRegistry public immutable doubleLock;
    address public immutable treasury;

    Params public params;
    address[3] private auditorSet;
    address[3] private grievanceSet;

    mapping(uint16 => uint256) public bonds;
    mapping(uint16 => uint32) public pendingAgainst;
    uint256 public bountyPool;
    uint256 public treasuryBalance;
    uint256 public reportCount;
    mapping(uint256 => Report) private reports;
    mapping(uint256 => mapping(uint16 => bool)) public centrePaid;

    error ZeroAddress();
    error InvalidParams();
    error NotCentreAccount(uint16 centreIndex, address caller);
    error StakeLockedDuringActiveExam();
    error PendingReportsAgainstCentre(uint16 centreIndex);
    error InsufficientBond(uint256 available, uint256 requested);
    error NotDoubleLockExam(uint256 examId);
    error ExamStillDraft(uint256 examId);
    error ZeroCommitment();
    error WrongState(State actual);
    error CommitmentMismatch();
    error BadReporterSignature();
    error QuorumNotMet(uint8 signers);
    error InvalidCentre(uint16 centreIndex);
    error SeatNotInCommittedRoot();
    error ReportAfterExamEnd();
    error ChallengeWindowClosed();
    error ChallengeWindowOpen();
    error NothingToChallenge();
    error WrongChallengeBond(uint256 expected);
    error NoReward();
    error AlreadyClaimed();
    error OnlyTreasury();
    error EthTransferFailed();

    event CentreBondDeposited(uint16 indexed centreIndex, uint256 amount, uint256 newBond);
    event CentreBondWithdrawn(uint16 indexed centreIndex, uint256 amount, uint256 newBond);
    event PoolFunded(address indexed from, uint256 amount);
    event LeakCommitted(uint256 indexed reportId, uint256 indexed examId, bytes32 commitment, uint64 committedAt);
    event LeakRevealed(uint256 indexed reportId, bytes32 leakDigest, bytes32 evidenceHash, address reporter);
    event TraceAttested(
        uint256 indexed reportId,
        uint256 indexed examId,
        uint16 indexed centreIndex,
        Phase phase,
        bytes32 seatHash,
        uint32 scoreMilli,
        uint64 challengeDeadline
    );
    event BreachAlert(uint256 indexed examId, uint16 indexed centreIndex, uint256 reportId);
    event AbortRecommended(uint256 indexed examId, uint16 indexed centreIndex, uint256 reportId);
    event ReportRejected(uint256 indexed reportId, bool fake);
    event ReportChallenged(uint256 indexed reportId, address challenger);
    event ChallengeResolved(uint256 indexed reportId, bool upheld);
    event ReportFinalized(
        uint256 indexed reportId,
        uint16 indexed centreIndex,
        Phase phase,
        uint256 slashed,
        uint256 reward,
        bool duplicate
    );
    event RewardClaimed(uint256 indexed reportId, address indexed payTo, uint256 amount);
    event TreasuryClaimed(uint256 amount);

    constructor(
        address admin,
        address _examRegistry,
        address _custodyRegistry,
        address _doubleLock,
        address _treasury,
        address[3] memory auditors,
        address[3] memory grievanceCommittee,
        Params memory _params
    ) EIP712("PaperGuardLeakBounty", "1") {
        if (admin == address(0) || _treasury == address(0)) revert ZeroAddress();
        for (uint8 i = 0; i < 3; i++) {
            if (auditors[i] == address(0) || grievanceCommittee[i] == address(0)) revert ZeroAddress();
        }
        if (
            _params.centreBond == 0 ||
            _params.slashDuringExam > _params.centreBond ||
            _params.rewardPreStart > _params.centreBond ||
            _params.rewardDuringExam > _params.slashDuringExam ||
            _params.poolShareBps > 10_000 ||
            _params.challengeWindow == 0
        ) revert InvalidParams();
        examRegistry = ExamRegistry(_examRegistry);
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        doubleLock = DoubleLockRegistry(_doubleLock);
        treasury = _treasury;
        auditorSet = auditors;
        grievanceSet = grievanceCommittee;
        params = _params;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ───────────── centre security deposits ─────────────

    function _requireCentreAccount(uint16 centreIndex) private view {
        (address account, bytes32 registeredKey, bool registered) = custodyRegistry.centres(centreIndex);
        if (!registered || account != msg.sender || registeredKey == bytes32(0)) {
            revert NotCentreAccount(centreIndex, msg.sender);
        }
    }

    function depositCentreBond(uint16 centreIndex) external payable {
        _requireCentreAccount(centreIndex);
        if (msg.value == 0) revert InvalidParams();
        bonds[centreIndex] += msg.value;
        emit CentreBondDeposited(centreIndex, msg.value, bonds[centreIndex]);
    }

    function withdrawCentreBond(uint16 centreIndex, uint256 amount) external nonReentrant {
        _requireCentreAccount(centreIndex);
        if (custodyRegistry.activeExamLocks() > 0) revert StakeLockedDuringActiveExam();
        if (pendingAgainst[centreIndex] > 0) revert PendingReportsAgainstCentre(centreIndex);
        if (bonds[centreIndex] < amount) revert InsufficientBond(bonds[centreIndex], amount);
        bonds[centreIndex] -= amount;
        emit CentreBondWithdrawn(centreIndex, amount, bonds[centreIndex]);
        _send(msg.sender, amount);
    }

    function isBonded(uint16 centreIndex) external view returns (bool) {
        return bonds[centreIndex] >= params.centreBond;
    }

    function fundPool() external payable {
        bountyPool += msg.value;
        emit PoolFunded(msg.sender, msg.value);
    }

    // ───────────── reports ─────────────

    function commitLeak(uint256 examId, bytes32 commitment) external returns (uint256 reportId) {
        if (commitment == bytes32(0)) revert ZeroCommitment();
        if (!doubleLock.isDoubleLock(examId)) revert NotDoubleLockExam(examId);
        if (examRegistry.getExam(examId).state == ExamRegistry.LifecycleState.Draft) {
            revert ExamStillDraft(examId);
        }
        reportId = ++reportCount;
        Report storage r = reports[reportId];
        r.examId = examId;
        r.commitment = commitment;
        r.committedAt = uint64(block.timestamp);
        r.state = State.Committed;
        emit LeakCommitted(reportId, examId, commitment, r.committedAt);
    }

    function revealLeak(
        uint256 reportId,
        bytes32 leakDigest,
        bytes32 salt,
        address reporter,
        bytes32 evidenceHash,
        bytes calldata reporterSignature
    ) external {
        Report storage r = reports[reportId];
        if (r.state != State.Committed) revert WrongState(r.state);
        if (keccak256(abi.encode(r.examId, leakDigest, salt, reporter)) != r.commitment) {
            revert CommitmentMismatch();
        }
        bytes32 digest = _hashTypedDataV4(
            keccak256(abi.encode(REVEAL_TYPEHASH, reportId, leakDigest, evidenceHash))
        );
        if (ECDSA.recover(digest, reporterSignature) != reporter) revert BadReporterSignature();
        r.reporter = reporter;
        r.leakDigest = leakDigest;
        r.evidenceHash = evidenceHash;
        r.state = State.Revealed;
        emit LeakRevealed(reportId, leakDigest, evidenceHash, reporter);
    }

    function traceDigest(TraceClaim calldata claim) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    TRACE_TYPEHASH,
                    claim.reportId,
                    claim.centreIndex,
                    claim.seatHash,
                    claim.codewordDigest,
                    claim.scoreMilli
                )
            )
        );
    }

    /// @notice v2 codeword leaf, matching the board's StandardMerkleTree encoding.
    function seatLeaf(
        uint256 examId,
        uint16 centreIndex,
        bytes32 seatHash,
        bytes32 codewordDigest
    ) public pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(examId, centreIndex, seatHash, codewordDigest))));
    }

    function attestTrace(
        TraceClaim calldata claim,
        bytes32[] calldata leafProof,
        bytes[] calldata auditorSignatures
    ) external {
        Report storage r = reports[claim.reportId];
        if (r.state != State.Revealed) revert WrongState(r.state);
        uint8 signers = QuorumLib.countSigners(traceDigest(claim), auditorSet, auditorSignatures);
        if (signers < QUORUM) revert QuorumNotMet(signers);

        (Phase phase, uint64 startTime) = _verifySeatAndPhase(r, claim, leafProof);

        r.phase = phase;
        r.centreIndex = claim.centreIndex;
        r.seatHash = claim.seatHash;
        r.codewordDigest = claim.codewordDigest;
        r.scoreMilli = claim.scoreMilli;
        r.challengeDeadline = uint64(block.timestamp) + params.challengeWindow;
        r.state = State.Attested;
        if (phase != Phase.PreRelease) pendingAgainst[claim.centreIndex] += 1;
        _emitAttested(claim.reportId, r, startTime);
    }

    function _verifySeatAndPhase(
        Report storage r,
        TraceClaim calldata claim,
        bytes32[] calldata leafProof
    ) private view returns (Phase phase, uint64 startTime) {
        ExamRegistry.Exam memory exam = examRegistry.getExam(r.examId);
        if (claim.centreIndex >= exam.centreCount) revert InvalidCentre(claim.centreIndex);
        bytes32 leaf = seatLeaf(r.examId, claim.centreIndex, claim.seatHash, claim.codewordDigest);
        if (!MerkleProof.verifyCalldata(leafProof, exam.codewordMerkleRoot, leaf)) {
            revert SeatNotInCommittedRoot();
        }
        uint64 releaseTime = doubleLock.getConfig(r.examId).releaseTime;
        if (r.committedAt < releaseTime) phase = Phase.PreRelease;
        else if (r.committedAt < exam.startTime) phase = Phase.PreStart;
        else if (r.committedAt < exam.endTime) phase = Phase.DuringExam;
        else revert ReportAfterExamEnd();
        startTime = exam.startTime;
    }

    function _emitAttested(uint256 reportId, Report storage r, uint64 startTime) private {
        emit TraceAttested(
            reportId,
            r.examId,
            r.centreIndex,
            r.phase,
            r.seatHash,
            r.scoreMilli,
            r.challengeDeadline
        );
        if (r.phase == Phase.PreRelease) {
            emit BreachAlert(r.examId, r.centreIndex, reportId);
        } else if (r.phase == Phase.PreStart && block.timestamp < startTime) {
            emit AbortRecommended(r.examId, r.centreIndex, reportId);
        }
    }

    function rejectReport(uint256 reportId, bool fake, bytes[] calldata auditorSignatures) external {
        Report storage r = reports[reportId];
        if (r.state != State.Revealed) revert WrongState(r.state);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(REJECTION_TYPEHASH, reportId, fake)));
        uint8 signers = QuorumLib.countSigners(digest, auditorSet, auditorSignatures);
        if (signers < QUORUM) revert QuorumNotMet(signers);
        r.state = State.Rejected;
        emit ReportRejected(reportId, fake);
    }

    function challenge(uint256 reportId) external payable {
        Report storage r = reports[reportId];
        if (r.state != State.Attested || r.challengeUpheld) revert WrongState(r.state);
        if (block.timestamp > r.challengeDeadline) revert ChallengeWindowClosed();
        if (r.phase == Phase.PreRelease) revert NothingToChallenge();
        _requireCentreAccount(r.centreIndex);
        if (msg.value != params.challengeBond) revert WrongChallengeBond(params.challengeBond);
        r.challenger = msg.sender;
        r.state = State.Challenged;
        emit ReportChallenged(reportId, msg.sender);
    }

    function resolveChallenge(
        uint256 reportId,
        bool upheld,
        bytes[] calldata grievanceSignatures
    ) external nonReentrant {
        Report storage r = reports[reportId];
        if (r.state != State.Challenged) revert WrongState(r.state);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RULING_TYPEHASH, reportId, upheld)));
        uint8 signers = QuorumLib.countSigners(digest, grievanceSet, grievanceSignatures);
        if (signers < QUORUM) revert QuorumNotMet(signers);
        emit ChallengeResolved(reportId, upheld);
        if (upheld) {
            // accusation stands: challenge bond forfeited to the bounty pool, finalizable now
            bountyPool += params.challengeBond;
            r.challengeUpheld = true;
            r.state = State.Attested;
        } else {
            pendingAgainst[r.centreIndex] -= 1;
            r.state = State.Rejected;
            _send(r.challenger, params.challengeBond);
        }
    }

    function finalize(uint256 reportId) external nonReentrant {
        Report storage r = reports[reportId];
        if (r.state != State.Attested) revert WrongState(r.state);
        if (!r.challengeUpheld && block.timestamp <= r.challengeDeadline) revert ChallengeWindowOpen();

        uint16 c = r.centreIndex;
        bool slashing = r.phase != Phase.PreRelease;
        if (slashing) pendingAgainst[c] -= 1;

        if (centrePaid[r.examId][c]) {
            r.state = State.Duplicate;
            emit ReportFinalized(reportId, c, r.phase, 0, 0, true);
            return;
        }
        centrePaid[r.examId][c] = true;

        uint256 slashed = 0;
        uint256 reward = 0;
        if (r.phase == Phase.PreRelease) {
            reward = _min(params.rewardPreRelease, bountyPool);
            bountyPool -= reward;
        } else {
            slashed = r.phase == Phase.PreStart ? bonds[c] : _min(bonds[c], params.slashDuringExam);
            bonds[c] -= slashed;
            uint256 configured = r.phase == Phase.PreStart ? params.rewardPreStart : params.rewardDuringExam;
            reward = _min(configured, slashed);
            uint256 rest = slashed - reward;
            uint256 toPool = (rest * params.poolShareBps) / 10_000;
            bountyPool += toPool;
            treasuryBalance += rest - toPool;
        }
        r.reward = reward;
        r.state = State.Finalized;
        emit ReportFinalized(reportId, c, r.phase, slashed, reward, false);
    }

    function claimReward(uint256 reportId, address payTo, bytes calldata reporterSignature) external nonReentrant {
        Report storage r = reports[reportId];
        if (r.state != State.Finalized) revert WrongState(r.state);
        if (r.reward == 0) revert NoReward();
        if (r.rewardClaimed) revert AlreadyClaimed();
        if (payTo == address(0)) revert ZeroAddress();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, reportId, payTo)));
        if (ECDSA.recover(digest, reporterSignature) != r.reporter) revert BadReporterSignature();
        r.rewardClaimed = true;
        emit RewardClaimed(reportId, payTo, r.reward);
        _send(payTo, r.reward);
    }

    function claimTreasury() external nonReentrant {
        if (msg.sender != treasury) revert OnlyTreasury();
        uint256 amount = treasuryBalance;
        treasuryBalance = 0;
        emit TreasuryClaimed(amount);
        _send(treasury, amount);
    }

    // ───────────── views ─────────────

    function getReport(uint256 reportId) external view returns (Report memory) {
        return reports[reportId];
    }

    function getAuditors() external view returns (address[3] memory) {
        return auditorSet;
    }

    function getGrievanceCommittee() external view returns (address[3] memory) {
        return grievanceSet;
    }

    function _min(uint256 a, uint256 b) private pure returns (uint256) {
        return a < b ? a : b;
    }

    /// @dev Push payment is deliberate: the reward recipient is authorised by the reporter's EIP-712
    ///      signature and a fresh payout address would hold no ETH to pay gas for a pull withdrawal.
    ///      All callers update state first (checks-effects-interactions) and are nonReentrant.
    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }
}
