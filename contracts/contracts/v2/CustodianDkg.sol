// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {CustodyRegistry} from "../CustodyRegistry.sol";
import {Bn254} from "./Bn254.sol";

/**
 * @title CustodianDkg
 * @notice On-chain coordinator for the custodians' key ceremony (Pedersen joint-Feldman DKG, BN254).
 *         Custodians post public commitments here; private shares travel ECIES-encrypted via the relay.
 *         The group public key and every custodian's verification key are computed on-chain from the
 *         commitments, so nobody — including the board — has to be trusted to publish them.
 * @dev Phases per epoch: Dealing → Complaints → Answers → finalize().
 *      A dealer is disqualified if it never posted, or left a complaint unanswered with a valid share.
 */
contract CustodianDkg is AccessControl {
    bytes32 public constant BOARD_ADMIN_ROLE = keccak256("BOARD_ADMIN_ROLE");
    bytes32 public constant REASON_DKG_DISQUALIFIED = keccak256("DKG_DISQUALIFIED");

    uint8 public constant PARTICIPANTS = 5;
    uint8 public constant THRESHOLD = 3;

    struct Epoch {
        uint64 dealingEnd;
        uint64 complaintEnd;
        uint64 answerEnd;
        bool opened;
        bool finalized;
        uint8 qualifiedCount;
        uint256[2] groupPublicKey;
    }

    CustodyRegistry public immutable custodyRegistry;
    uint256 public immutable disqualificationPenalty;

    uint256 public currentEpoch;
    mapping(uint256 => Epoch) private epochs;
    /// epoch => index (1..5) => participant address
    mapping(uint256 => mapping(uint8 => address)) public participantAt;
    /// epoch => participant => index (0 = not a participant)
    mapping(uint256 => mapping(address => uint8)) public indexOf;
    /// epoch => dealer index => commitments C_0..C_2
    mapping(uint256 => mapping(uint8 => uint256[2][3])) private commitments;
    mapping(uint256 => mapping(uint8 => bool)) public hasPosted;
    /// epoch => dealer => complainer => open complaint
    mapping(uint256 => mapping(uint8 => mapping(uint8 => bool))) public openComplaint;
    mapping(uint256 => mapping(uint8 => uint8)) public openComplaintCount;
    mapping(uint256 => mapping(uint8 => bool)) public qualified;
    /// epoch => custodian index => confirmed every share it received verified
    mapping(uint256 => mapping(uint8 => bool)) public acknowledged;
    mapping(uint256 => uint8) public acknowledgedCount;
    mapping(uint256 => uint8) public postedCount;

    error NotParticipant(address account);
    error EpochNotOpen(uint256 epoch);
    error EpochAlreadyFinalized(uint256 epoch);
    error WrongPhase();
    error NeedFiveCustodians(uint256 count);
    error InvalidPeriods();
    error AlreadyPosted();
    error InvalidCommitment(uint8 slot);
    error DealerDidNotPost(uint8 dealer);
    error SelfComplaint();
    error NoOpenComplaint();
    error InvalidRevealedShare();
    error NotEnoughQualified(uint8 qualifiedCount);
    error InvalidIndex(uint8 index);
    error NotFinalized(uint256 epoch);
    error NotAllPosted(uint8 posted);

    event EpochOpened(uint256 indexed epoch, address[5] participants, uint64 dealingEnd, uint64 complaintEnd, uint64 answerEnd);
    event CommitmentsPosted(uint256 indexed epoch, uint8 indexed dealer, uint256[2][3] commitments);
    event ComplaintFiled(uint256 indexed epoch, uint8 indexed dealer, uint8 indexed complainer);
    event ComplaintAnswered(uint256 indexed epoch, uint8 indexed dealer, uint8 indexed complainer, uint256 share);
    event SharesAcknowledged(uint256 indexed epoch, uint8 indexed index, uint8 acknowledgedCount);
    event EpochFinalized(uint256 indexed epoch, uint256[2] groupPublicKey, uint8 qualifiedCount);
    event DealerDisqualified(uint256 indexed epoch, uint8 indexed dealer, address account);
    event DealerSlashed(uint256 indexed epoch, uint8 indexed dealer, uint256 amount);

    constructor(address admin, address _custodyRegistry, uint256 _disqualificationPenalty) {
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        disqualificationPenalty = _disqualificationPenalty;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(BOARD_ADMIN_ROLE, admin);
    }

    /// @notice Starts a new ceremony with the 5 currently registered custodians.
    function openEpoch(
        uint64 dealingPeriod,
        uint64 complaintPeriod,
        uint64 answerPeriod
    ) external onlyRole(BOARD_ADMIN_ROLE) returns (uint256 epoch) {
        if (dealingPeriod == 0 || complaintPeriod == 0 || answerPeriod == 0) revert InvalidPeriods();
        address[] memory list = custodyRegistry.getCustodians();
        if (list.length != PARTICIPANTS) revert NeedFiveCustodians(list.length);

        epoch = ++currentEpoch;
        Epoch storage e = epochs[epoch];
        e.opened = true;
        e.dealingEnd = uint64(block.timestamp) + dealingPeriod;
        e.complaintEnd = e.dealingEnd + complaintPeriod;
        e.answerEnd = e.complaintEnd + answerPeriod;

        address[5] memory snapshot = [address(0), address(0), address(0), address(0), address(0)];
        for (uint8 i = 0; i < PARTICIPANTS; i++) {
            participantAt[epoch][i + 1] = list[i];
            indexOf[epoch][list[i]] = i + 1;
            snapshot[i] = list[i];
        }
        emit EpochOpened(epoch, snapshot, e.dealingEnd, e.complaintEnd, e.answerEnd);
    }

    function _participant(uint256 epoch) private view returns (uint8 idx) {
        idx = indexOf[epoch][msg.sender];
        if (idx == 0) revert NotParticipant(msg.sender);
    }

    function _epoch(uint256 epoch) private view returns (Epoch storage e) {
        e = epochs[epoch];
        if (!e.opened) revert EpochNotOpen(epoch);
        if (e.finalized) revert EpochAlreadyFinalized(epoch);
    }

    /// @notice Dealer posts its 3 Feldman commitments (degree-2 polynomial).
    function postCommitments(uint256 epoch, uint256[2][3] calldata c) external {
        Epoch storage e = _epoch(epoch);
        if (block.timestamp > e.dealingEnd) revert WrongPhase();
        uint8 idx = _participant(epoch);
        if (hasPosted[epoch][idx]) revert AlreadyPosted();
        for (uint8 k = 0; k < THRESHOLD; k++) {
            if (!Bn254.isOnCurve(c[k])) revert InvalidCommitment(k);
        }
        commitments[epoch][idx] = c;
        hasPosted[epoch][idx] = true;
        postedCount[epoch] += 1;
        emit CommitmentsPosted(epoch, idx, c);
    }

    /**
     * @notice Fast path for an honest ceremony: once all 5 dealers have posted, each custodian confirms
     *         it verified every share it received. With 5/5 confirmations and no open complaints the
     *         ceremony may be finalized immediately instead of waiting out the complaint windows.
     */
    function acknowledgeShares(uint256 epoch) external {
        Epoch storage e = _epoch(epoch);
        if (block.timestamp > e.complaintEnd) revert WrongPhase();
        uint8 idx = _participant(epoch);
        if (postedCount[epoch] != PARTICIPANTS) revert NotAllPosted(postedCount[epoch]);
        if (acknowledged[epoch][idx]) return;
        acknowledged[epoch][idx] = true;
        acknowledgedCount[epoch] += 1;
        emit SharesAcknowledged(epoch, idx, acknowledgedCount[epoch]);
    }

    function _fastPathReady(uint256 epoch) private view returns (bool) {
        if (acknowledgedCount[epoch] != PARTICIPANTS) return false;
        for (uint8 d = 1; d <= PARTICIPANTS; d++) {
            if (openComplaintCount[epoch][d] != 0) return false;
        }
        return true;
    }

    /// @notice A custodian complains that `dealer`'s private share to it failed verification.
    function complain(uint256 epoch, uint8 dealer) external {
        Epoch storage e = _epoch(epoch);
        if (block.timestamp <= e.dealingEnd || block.timestamp > e.complaintEnd) revert WrongPhase();
        uint8 idx = _participant(epoch);
        if (dealer == idx) revert SelfComplaint();
        if (dealer < 1 || dealer > PARTICIPANTS) revert InvalidIndex(dealer);
        if (!hasPosted[epoch][dealer]) revert DealerDidNotPost(dealer);
        if (openComplaint[epoch][dealer][idx]) return;
        openComplaint[epoch][dealer][idx] = true;
        openComplaintCount[epoch][dealer] += 1;
        emit ComplaintFiled(epoch, dealer, idx);
    }

    /// @notice Accused dealer publicly reveals the share it owes `complainer`; must match its commitments.
    function answerComplaint(uint256 epoch, uint8 complainer, uint256 share) external {
        Epoch storage e = _epoch(epoch);
        if (block.timestamp <= e.complaintEnd || block.timestamp > e.answerEnd) revert WrongPhase();
        uint8 dealer = _participant(epoch);
        if (!openComplaint[epoch][dealer][complainer]) revert NoOpenComplaint();
        if (!_shareMatches(epoch, dealer, complainer, share)) revert InvalidRevealedShare();
        openComplaint[epoch][dealer][complainer] = false;
        openComplaintCount[epoch][dealer] -= 1;
        emit ComplaintAnswered(epoch, dealer, complainer, share);
    }

    /// @notice Closes the ceremony: computes the group key from qualified dealers and slashes the rest.
    function finalize(uint256 epoch) external {
        Epoch storage e = _epoch(epoch);
        if (block.timestamp <= e.answerEnd && !_fastPathReady(epoch)) revert WrongPhase();

        uint256[2] memory pk = [uint256(0), uint256(0)];
        uint8 count = 0;
        for (uint8 d = 1; d <= PARTICIPANTS; d++) {
            if (hasPosted[epoch][d] && openComplaintCount[epoch][d] == 0) {
                qualified[epoch][d] = true;
                pk = count == 0 ? commitments[epoch][d][0] : Bn254.add(pk, commitments[epoch][d][0]);
                count++;
            }
        }
        if (count < THRESHOLD) revert NotEnoughQualified(count);
        e.finalized = true;
        e.qualifiedCount = count;
        e.groupPublicKey = pk;
        emit EpochFinalized(epoch, pk, count);

        for (uint8 d = 1; d <= PARTICIPANTS; d++) {
            if (!qualified[epoch][d]) {
                address account = participantAt[epoch][d];
                emit DealerDisqualified(epoch, d, account);
                if (disqualificationPenalty > 0) {
                    // slashed amount is also emitted by CustodyRegistry.CustodianSlashed
                    uint256 slashed = custodyRegistry.slashCustodian(
                        account,
                        disqualificationPenalty,
                        REASON_DKG_DISQUALIFIED,
                        0
                    );
                    emit DealerSlashed(epoch, d, slashed);
                }
            }
        }
    }

    // ───────────── views ─────────────

    function isFinalized(uint256 epoch) external view returns (bool) {
        return epochs[epoch].finalized;
    }

    function getEpoch(uint256 epoch) external view returns (Epoch memory) {
        return epochs[epoch];
    }

    function groupPublicKey(uint256 epoch) external view returns (uint256[2] memory) {
        if (!epochs[epoch].finalized) revert NotFinalized(epoch);
        return epochs[epoch].groupPublicKey;
    }

    function getCommitments(uint256 epoch, uint8 dealer) external view returns (uint256[2][3] memory) {
        return commitments[epoch][dealer];
    }

    /// @notice PK_i = Σ_{qualified d} Σ_k C_dk · i^k
    function verificationKey(uint256 epoch, uint8 index) public view returns (uint256[2] memory vk) {
        if (!epochs[epoch].finalized) revert NotFinalized(epoch);
        if (index < 1 || index > PARTICIPANTS) revert InvalidIndex(index);
        bool started = false;
        for (uint8 d = 1; d <= PARTICIPANTS; d++) {
            if (!qualified[epoch][d]) continue;
            uint256[2] memory term = _evalCommitments(epoch, d, index);
            vk = started ? Bn254.add(vk, term) : term;
            started = true;
        }
    }

    function _evalCommitments(uint256 epoch, uint8 dealer, uint8 x) private view returns (uint256[2] memory acc) {
        uint256 xPow = 1;
        for (uint8 k = 0; k < THRESHOLD; k++) {
            uint256[2] memory term = Bn254.mul(commitments[epoch][dealer][k], xPow);
            acc = k == 0 ? term : Bn254.add(acc, term);
            xPow = mulmod(xPow, x, Bn254.Q);
        }
    }

    function _shareMatches(uint256 epoch, uint8 dealer, uint8 recipient, uint256 share) private view returns (bool) {
        if (share == 0 || share >= Bn254.Q) return false;
        uint256[2] memory lhs = Bn254.mul(Bn254.generator(), share);
        uint256[2] memory rhs = _evalCommitments(epoch, dealer, recipient);
        return lhs[0] == rhs[0] && lhs[1] == rhs[1];
    }
}
