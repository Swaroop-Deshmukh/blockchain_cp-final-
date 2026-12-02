// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {CustodyRegistry} from "../CustodyRegistry.sol";
import {ExamRegistry} from "../ExamRegistry.sol";
import {DoubleLockRegistry} from "./DoubleLockRegistry.sol";

/**
 * @title CentreOpening
 * @notice The on-site lock. Each centre has a 5-member Opening Committee (Superintendent, Deputy,
 *         Board Observer, 2 senior invigilators). The centre proposes the committee and its X25519
 *         committee public key; the board approves it (the board appoints the Observer).
 *         After the paper is opened, at least 3 members INCLUDING the Observer sign an EIP-712 opening
 *         record, which anyone may submit here (e.g. once an offline centre is back online).
 * @dev Custodians encrypt v2 unlock pieces to `committeeKey(centre)`. If a committee is replaced after
 *      pieces were delivered, the old pieces are useless to the new key and must be re-delivered.
 */
contract CentreOpening is AccessControl, EIP712 {
    bytes32 public constant BOARD_ADMIN_ROLE = keccak256("BOARD_ADMIN_ROLE");
    uint8 public constant COMMITTEE_SIZE = 5;
    uint8 public constant OPENING_QUORUM = 3;

    bytes32 public constant PAPER_OPENING_TYPEHASH = keccak256(
        "PaperOpening(uint256 examId,uint16 centreIndex,uint64 round,uint64 openedAt,uint32 committeeVersion)"
    );

    struct Committee {
        bytes32 centrePublicKey;
        address[5] members;
        uint8 observerSlot;
        uint32 version;
        bool active;
    }

    struct Opening {
        uint64 openedAt;
        uint64 recordedAt;
        uint8 openersBitmap;
        uint32 committeeVersion;
        bool recorded;
    }

    CustodyRegistry public immutable custodyRegistry;
    ExamRegistry public immutable examRegistry;
    DoubleLockRegistry public immutable doubleLock;

    mapping(uint16 => Committee) private committees;
    mapping(uint16 => Committee) private pending;
    mapping(uint16 => bool) public hasPending;
    mapping(uint256 => mapping(uint16 => Opening)) private openings;

    error NotCentreAccount(uint16 centreIndex, address caller);
    error InvalidCommittee();
    error NoPendingCommittee(uint16 centreIndex);
    error NoActiveCommittee(uint16 centreIndex);
    error NotDoubleLockExam(uint256 examId);
    error WrongRound(uint64 expected, uint64 got);
    error OpenedBeforeReleaseTime(uint64 openedAt, uint64 releaseTime);
    error OpenedInFuture(uint64 openedAt);
    error ExamNotReleased(ExamRegistry.LifecycleState state);
    error AlreadyRecorded(uint256 examId, uint16 centreIndex);
    error ObserverSignatureMissing();
    error QuorumNotMet(uint8 signers);

    event CommitteeProposed(uint16 indexed centreIndex, bytes32 centrePublicKey, address[5] members, uint8 observerSlot);
    event CommitteeApproved(uint16 indexed centreIndex, uint32 version, bytes32 centrePublicKey, address[5] members, uint8 observerSlot);
    event PaperOpened(
        uint256 indexed examId,
        uint16 indexed centreIndex,
        uint64 openedAt,
        uint8 openersBitmap,
        uint32 committeeVersion,
        address[] signers
    );

    constructor(
        address admin,
        address _custodyRegistry,
        address _examRegistry,
        address _doubleLock
    ) EIP712("PaperGuardCentreOpening", "1") {
        custodyRegistry = CustodyRegistry(_custodyRegistry);
        examRegistry = ExamRegistry(_examRegistry);
        doubleLock = DoubleLockRegistry(_doubleLock);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(BOARD_ADMIN_ROLE, admin);
    }

    /// @notice Called by the centre's registered account after the committee ceremony.
    function proposeCommittee(
        uint16 centreIndex,
        bytes32 centrePublicKey,
        address[5] calldata members,
        uint8 observerSlot
    ) external {
        (address account, bytes32 registeredKey, bool registered) = custodyRegistry.centres(centreIndex);
        if (!registered || account != msg.sender || registeredKey == bytes32(0)) {
            revert NotCentreAccount(centreIndex, msg.sender);
        }
        if (centrePublicKey == bytes32(0) || observerSlot >= COMMITTEE_SIZE) revert InvalidCommittee();
        for (uint8 i = 0; i < COMMITTEE_SIZE; i++) {
            if (members[i] == address(0)) revert InvalidCommittee();
            for (uint8 j = i + 1; j < COMMITTEE_SIZE; j++) {
                if (members[i] == members[j]) revert InvalidCommittee();
            }
        }
        pending[centreIndex] = Committee(centrePublicKey, members, observerSlot, 0, false);
        hasPending[centreIndex] = true;
        emit CommitteeProposed(centreIndex, centrePublicKey, members, observerSlot);
    }

    /// @notice Board approves (it appointed the Observer). Replaces any previous committee.
    function approveCommittee(uint16 centreIndex) external onlyRole(BOARD_ADMIN_ROLE) {
        if (!hasPending[centreIndex]) revert NoPendingCommittee(centreIndex);
        Committee memory c = pending[centreIndex];
        c.version = committees[centreIndex].version + 1;
        c.active = true;
        committees[centreIndex] = c;
        delete pending[centreIndex];
        hasPending[centreIndex] = false;
        emit CommitteeApproved(centreIndex, c.version, c.centrePublicKey, c.members, c.observerSlot);
    }

    function getCommittee(uint16 centreIndex) external view returns (Committee memory) {
        return committees[centreIndex];
    }

    function committeeKey(uint16 centreIndex) external view returns (bytes32) {
        Committee storage c = committees[centreIndex];
        if (!c.active) revert NoActiveCommittee(centreIndex);
        return c.centrePublicKey;
    }

    function openingDigest(
        uint256 examId,
        uint16 centreIndex,
        uint64 round,
        uint64 openedAt,
        uint32 committeeVersion
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(PAPER_OPENING_TYPEHASH, examId, centreIndex, round, openedAt, committeeVersion))
        );
    }

    function recordOpening(
        uint256 examId,
        uint16 centreIndex,
        uint64 round,
        uint64 openedAt,
        bytes[] calldata signatures
    ) external {
        Committee storage c = committees[centreIndex];
        if (!c.active) revert NoActiveCommittee(centreIndex);
        DoubleLockRegistry.ExamConfig memory cfg = doubleLock.getConfig(examId);
        if (!cfg.configured) revert NotDoubleLockExam(examId);
        if (round != cfg.timelockRound) revert WrongRound(cfg.timelockRound, round);
        if (openedAt < cfg.releaseTime) revert OpenedBeforeReleaseTime(openedAt, cfg.releaseTime);
        if (openedAt > block.timestamp) revert OpenedInFuture(openedAt);
        ExamRegistry.LifecycleState st = examRegistry.getExam(examId).state;
        if (
            st != ExamRegistry.LifecycleState.Released &&
            st != ExamRegistry.LifecycleState.Running &&
            st != ExamRegistry.LifecycleState.Closed &&
            st != ExamRegistry.LifecycleState.Audited
        ) revert ExamNotReleased(st);
        if (openings[examId][centreIndex].recorded) revert AlreadyRecorded(examId, centreIndex);

        bytes32 digest = openingDigest(examId, centreIndex, round, openedAt, c.version);
        uint8 bitmap;
        uint8 count;
        address[] memory signers = new address[](signatures.length);
        for (uint256 i = 0; i < signatures.length; i++) {
            (address signer, ECDSA.RecoverError err, bytes32 errArg) = ECDSA.tryRecover(digest, signatures[i]);
            if (err != ECDSA.RecoverError.NoError || errArg != bytes32(0)) continue;
            for (uint8 m = 0; m < COMMITTEE_SIZE; m++) {
                if (c.members[m] == signer && (bitmap & (uint8(1) << m)) == 0) {
                    bitmap |= uint8(1) << m;
                    signers[count] = signer;
                    count++;
                    break;
                }
            }
        }
        if ((bitmap & (uint8(1) << c.observerSlot)) == 0) revert ObserverSignatureMissing();
        if (count < OPENING_QUORUM) revert QuorumNotMet(count);
        assembly {
            mstore(signers, count)
        }

        openings[examId][centreIndex] = Opening(openedAt, uint64(block.timestamp), bitmap, c.version, true);
        emit PaperOpened(examId, centreIndex, openedAt, bitmap, c.version, signers);
    }

    function getOpening(uint256 examId, uint16 centreIndex) external view returns (Opening memory) {
        return openings[examId][centreIndex];
    }
}
