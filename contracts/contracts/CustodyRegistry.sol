// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title CustodyRegistry
 * @notice Registers X25519 public keys for custodians and centres and holds custodian ETH stakes.
 * @dev Only public keys and stake balances live on-chain; secret keys never touch storage or events.
 */
contract CustodyRegistry is AccessControl, ReentrancyGuard {
    bytes32 public constant BOARD_ADMIN_ROLE = keccak256("BOARD_ADMIN_ROLE");
    bytes32 public constant SLASHING_ROLE = keccak256("SLASHING_ROLE");
    bytes32 public constant EXAM_LOCK_ROLE = keccak256("EXAM_LOCK_ROLE");
    bytes32 public constant CUSTODIAN_ROLE = keccak256("CUSTODIAN_ROLE");
    bytes32 public constant CENTRE_ROLE = keccak256("CENTRE_ROLE");

    uint256 public constant MAX_CUSTODIANS = 5;

    struct CustodianInfo {
        bytes32 x25519PublicKey;
        uint256 stake;
        uint256 totalDeposited;
        uint256 totalWithdrawn;
        uint256 totalSlashed;
        bool registered;
    }

    struct CentreInfo {
        address account;
        bytes32 x25519PublicKey;
        bool registered;
    }

    uint256 public immutable minStake;
    address public immutable treasury;
    uint256 public slashedTreasuryBalance;
    uint256 public activeExamLocks;

    mapping(address => CustodianInfo) public custodians;
    address[] private custodianList;
    mapping(uint16 => CentreInfo) public centres;

    error ZeroAddress();
    error ZeroPublicKey();
    error ZeroAmount();
    error MaxCustodiansReached();
    error CustodianAlreadyRegistered(address custodian);
    error CustodianNotRegistered(address custodian);
    error CentreNotRegistered(uint16 centreIndex);
    error UnauthorizedCentreAccount(uint16 centreIndex, address caller);
    error CentreAlreadyRegistered(uint16 centreIndex);
    error StakeLockedDuringActiveExam(uint256 activeLocks);
    error InsufficientStake(uint256 available, uint256 required);
    error OnlyTreasury();
    error NoSlashedFunds();
    error EthTransferFailed();

    event CustodianRegistered(address indexed custodian, bytes32 x25519PublicKey);
    event CustodianKeyRotated(address indexed custodian, bytes32 newX25519PublicKey);
    event CentreKeyUpdated(uint16 indexed centreIndex, address indexed account, bytes32 newX25519PublicKey);
    event StakeDeposited(address indexed custodian, uint256 amount, uint256 newStake);
    event StakeWithdrawn(address indexed custodian, uint256 amount, uint256 newStake);
    event CentreRegistered(uint16 indexed centreIndex, address indexed account, bytes32 x25519PublicKey);
    event CustodianSlashed(
        address indexed custodian,
        uint256 indexed examId,
        uint256 amount,
        bytes32 reasonCode,
        uint256 remainingStake
    );
    event SlashedFundsClaimed(address indexed treasury, uint256 amount);
    event ActiveExamLockChanged(uint256 newActiveLocks);

    /**
     * @param admin Initial DEFAULT_ADMIN_ROLE and BOARD_ADMIN_ROLE holder.
     * @param _minStake Minimum ETH stake required for a custodian to participate in release approvals.
     * @param _treasury Destination address receiving slashed ETH.
     */
    constructor(address admin, uint256 _minStake, address _treasury) {
        if (admin == address(0) || _treasury == address(0)) revert ZeroAddress();
        if (_minStake == 0) revert ZeroAmount();

        minStake = _minStake;
        treasury = _treasury;

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(BOARD_ADMIN_ROLE, admin);
    }

    /**
     * @notice Registers one of the 5 protocol custodians along with its 32-byte X25519 public key.
     */
    function registerCustodian(
        address custodian,
        bytes32 x25519PublicKey
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        if (custodian == address(0)) revert ZeroAddress();
        if (x25519PublicKey == bytes32(0)) revert ZeroPublicKey();
        if (custodians[custodian].registered) revert CustodianAlreadyRegistered(custodian);
        if (custodianList.length >= MAX_CUSTODIANS) revert MaxCustodiansReached();

        custodians[custodian] = CustodianInfo({
            x25519PublicKey: x25519PublicKey,
            stake: 0,
            totalDeposited: 0,
            totalWithdrawn: 0,
            totalSlashed: 0,
            registered: true
        });
        custodianList.push(custodian);
        _grantRole(CUSTODIAN_ROLE, custodian);

        emit CustodianRegistered(custodian, x25519PublicKey);
    }

    /**
     * @notice Deposits ETH stake for the calling registered custodian.
     */
    function depositStake() external payable nonReentrant {
        if (msg.value == 0) revert ZeroAmount();
        CustodianInfo storage info = custodians[msg.sender];
        if (!info.registered) revert CustodianNotRegistered(msg.sender);

        info.stake += msg.value;
        info.totalDeposited += msg.value;

        emit StakeDeposited(msg.sender, msg.value, info.stake);
    }

    /**
     * @notice Withdraws custodian ETH stake only when no exam is currently locked or running.
     */
    function withdrawStake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (activeExamLocks > 0) revert StakeLockedDuringActiveExam(activeExamLocks);

        CustodianInfo storage info = custodians[msg.sender];
        if (!info.registered) revert CustodianNotRegistered(msg.sender);
        if (info.stake < amount) revert InsufficientStake(info.stake, amount);

        info.stake -= amount;
        info.totalWithdrawn += amount;

        emit StakeWithdrawn(msg.sender, amount, info.stake);

        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    /**
     * @notice Allows a registered custodian to rotate its X25519 public key.
     */
    function rotateCustodianKey(bytes32 newX25519PublicKey) external {
        if (newX25519PublicKey == bytes32(0)) revert ZeroPublicKey();
        CustodianInfo storage info = custodians[msg.sender];
        if (!info.registered) revert CustodianNotRegistered(msg.sender);

        info.x25519PublicKey = newX25519PublicKey;
        emit CustodianKeyRotated(msg.sender, newX25519PublicKey);
    }

    /**
     * @notice Registers an exam centre account and its 32-byte X25519 public key.
     */
    function registerCentre(
        uint16 centreIndex,
        address account,
        bytes32 x25519PublicKey
    ) external onlyRole(BOARD_ADMIN_ROLE) {
        if (account == address(0)) revert ZeroAddress();
        if (x25519PublicKey == bytes32(0)) revert ZeroPublicKey();
        if (centres[centreIndex].registered) revert CentreAlreadyRegistered(centreIndex);

        centres[centreIndex] = CentreInfo({
            account: account,
            x25519PublicKey: x25519PublicKey,
            registered: true
        });
        _grantRole(CENTRE_ROLE, account);

        emit CentreRegistered(centreIndex, account, x25519PublicKey);
    }

    /**
     * @notice Allows a registered centre's own wallet to register/rotate its generated X25519 public key on-chain.
     */
    function updateCentreKey(uint16 centreIndex, bytes32 newX25519PublicKey) external {
        if (newX25519PublicKey == bytes32(0)) revert ZeroPublicKey();
        CentreInfo storage info = centres[centreIndex];
        if (!info.registered) revert CentreNotRegistered(centreIndex);
        if (info.account != msg.sender) revert UnauthorizedCentreAccount(centreIndex, msg.sender);

        info.x25519PublicKey = newX25519PublicKey;
        emit CentreKeyUpdated(centreIndex, msg.sender, newX25519PublicKey);
    }

    /**
     * @notice Slashes a non-compliant custodian's stake and credits the penalty to slashedTreasuryBalance.
     */
    function slashCustodian(
        address custodian,
        uint256 requestedAmount,
        bytes32 reasonCode,
        uint256 examId
    ) external onlyRole(SLASHING_ROLE) nonReentrant returns (uint256 slashedAmount) {
        CustodianInfo storage info = custodians[custodian];
        if (!info.registered) revert CustodianNotRegistered(custodian);

        slashedAmount = requestedAmount > info.stake ? info.stake : requestedAmount;
        if (slashedAmount == 0) {
            return 0;
        }

        info.stake -= slashedAmount;
        info.totalSlashed += slashedAmount;
        slashedTreasuryBalance += slashedAmount;

        emit CustodianSlashed(custodian, examId, slashedAmount, reasonCode, info.stake);
    }

    /**
     * @notice Pull-payment withdrawal of accumulated slashed funds by the immutable treasury.
     */
    function claimSlashedFunds() external nonReentrant {
        if (msg.sender != treasury) revert OnlyTreasury();
        uint256 amount = slashedTreasuryBalance;
        if (amount == 0) revert NoSlashedFunds();

        slashedTreasuryBalance = 0;
        emit SlashedFundsClaimed(treasury, amount);

        (bool ok, ) = treasury.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    /**
     * @notice Increments active exam lock count when an exam transitions to Locked.
     */
    function incrementActiveLock() external onlyRole(EXAM_LOCK_ROLE) {
        activeExamLocks += 1;
        emit ActiveExamLockChanged(activeExamLocks);
    }

    /**
     * @notice Decrements active exam lock count when an exam transitions to Closed or Aborted.
     */
    function decrementActiveLock() external onlyRole(EXAM_LOCK_ROLE) {
        if (activeExamLocks > 0) {
            activeExamLocks -= 1;
            emit ActiveExamLockChanged(activeExamLocks);
        }
    }

    function getCustodians() external view returns (address[] memory) {
        return custodianList;
    }

    function custodianCount() external view returns (uint256) {
        return custodianList.length;
    }

    function isRegisteredCustodian(address custodian) external view returns (bool) {
        return custodians[custodian].registered;
    }

    function isEligibleCustodian(address custodian) external view returns (bool) {
        CustodianInfo storage info = custodians[custodian];
        return info.registered && info.stake >= minStake;
    }
}
