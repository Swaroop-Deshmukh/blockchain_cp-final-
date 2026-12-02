// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ExamRegistry} from "../ExamRegistry.sol";
import {CustodianDkg} from "./CustodianDkg.sol";

interface ICentreBonds {
    function isBonded(uint16 centreIndex) external view returns (bool);
}

/**
 * @title DoubleLockRegistry
 * @notice Registers time beacons (drand quicknet format) and the double-lock settings of v2 exams:
 *         which custodian key ceremony (DKG epoch) the paper is sealed to, which beacon, and the
 *         beacon round whose time key opens it. Settable once, only while the exam is in Draft.
 * @dev v2 release schedule uses the existing ExamRegistry window (e.g. T−24h … T−2h); the time-lock
 *      round must fall strictly after the custodian window closes and no later than the exam start.
 */
contract DoubleLockRegistry is AccessControl {
    bytes32 public constant BOARD_ADMIN_ROLE = keccak256("BOARD_ADMIN_ROLE");

    struct Beacon {
        bytes publicKey; // 96-byte compressed BLS12-381 G2
        uint64 genesisTime;
        uint32 period;
        bool registered;
    }

    struct ExamConfig {
        uint256 dkgEpoch;
        bytes32 beaconId;
        uint64 timelockRound;
        uint64 releaseTime;
        bool configured;
    }

    ExamRegistry public immutable examRegistry;
    CustodianDkg public immutable dkg;
    ICentreBonds public centreBonds;

    mapping(bytes32 => Beacon) private beacons;
    mapping(uint256 => ExamConfig) private configs;

    error BeaconExists(bytes32 beaconId);
    error BeaconUnknown(bytes32 beaconId);
    error InvalidBeacon();
    error AlreadyConfigured(uint256 examId);
    error ExamNotDraft(uint256 examId);
    error DkgNotFinalized(uint256 epoch);
    error RoundOutsideAllowedRange(uint64 roundTime, uint64 windowEnd, uint64 startTime);
    error CentreNotBonded(uint16 centreIndex);
    error BondsAlreadySet();

    event BeaconRegistered(bytes32 indexed beaconId, bytes publicKey, uint64 genesisTime, uint32 period);
    event DoubleLockConfigured(uint256 indexed examId, uint256 dkgEpoch, bytes32 beaconId, uint64 timelockRound, uint64 releaseTime);

    constructor(address admin, address _examRegistry, address _dkg) {
        examRegistry = ExamRegistry(_examRegistry);
        dkg = CustodianDkg(_dkg);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(BOARD_ADMIN_ROLE, admin);
    }

    /// @notice One-time wiring to the bond holder so every centre of a v2 exam must hold a deposit.
    function setCentreBonds(address bonds) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (address(centreBonds) != address(0)) revert BondsAlreadySet();
        centreBonds = ICentreBonds(bonds);
    }

    function registerBeacon(
        bytes32 beaconId,
        bytes calldata publicKey,
        uint64 genesisTime,
        uint32 period
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        if (beacons[beaconId].registered) revert BeaconExists(beaconId);
        if (publicKey.length != 96 || period == 0 || genesisTime == 0) revert InvalidBeacon();
        beacons[beaconId] = Beacon(publicKey, genesisTime, period, true);
        emit BeaconRegistered(beaconId, publicKey, genesisTime, period);
    }

    function getBeacon(bytes32 beaconId) external view returns (Beacon memory) {
        return beacons[beaconId];
    }

    /// @notice drand convention: round 1 at genesis.
    function roundAt(bytes32 beaconId, uint64 ts) public view returns (uint64) {
        Beacon storage b = beacons[beaconId];
        if (!b.registered) revert BeaconUnknown(beaconId);
        if (ts < b.genesisTime) return 0;
        return (ts - b.genesisTime) / b.period + 1;
    }

    function roundTime(bytes32 beaconId, uint64 round) public view returns (uint64) {
        Beacon storage b = beacons[beaconId];
        if (!b.registered) revert BeaconUnknown(beaconId);
        return b.genesisTime + (round - 1) * b.period;
    }

    function configureExam(
        uint256 examId,
        uint256 dkgEpoch,
        bytes32 beaconId,
        uint64 timelockRound
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        if (configs[examId].configured) revert AlreadyConfigured(examId);
        ExamRegistry.Exam memory exam = examRegistry.getExam(examId);
        if (exam.state != ExamRegistry.LifecycleState.Draft) revert ExamNotDraft(examId);
        if (!dkg.isFinalized(dkgEpoch)) revert DkgNotFinalized(dkgEpoch);
        if (timelockRound == 0) revert InvalidBeacon();
        uint64 rt = roundTime(beaconId, timelockRound);
        if (rt <= exam.releaseWindowEnd || rt > exam.startTime) {
            revert RoundOutsideAllowedRange(rt, exam.releaseWindowEnd, exam.startTime);
        }
        if (address(centreBonds) != address(0)) {
            for (uint16 c = 0; c < exam.centreCount; c++) {
                if (!centreBonds.isBonded(c)) revert CentreNotBonded(c);
            }
        }
        configs[examId] = ExamConfig(dkgEpoch, beaconId, timelockRound, rt, true);
        emit DoubleLockConfigured(examId, dkgEpoch, beaconId, timelockRound, rt);
    }

    function getConfig(uint256 examId) external view returns (ExamConfig memory) {
        return configs[examId];
    }

    function isDoubleLock(uint256 examId) external view returns (bool) {
        return configs[examId].configured;
    }
}
