// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/**
 * @title Bn254
 * @notice Minimal BN254 (alt_bn128) G1 arithmetic over the EVM precompiles (0x06 ecAdd, 0x07 ecMul)
 *         and a Chaum–Pedersen DLEQ verifier matching packages/crypto threshold-elgamal.ts.
 * @dev Points are affine (x, y); the identity is (0, 0).
 */
library Bn254 {
    uint256 internal constant P =
        21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 internal constant Q =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 internal constant GX = 1;
    uint256 internal constant GY = 2;
    /// @dev keccak256("paperguard:v2:dleq:bn254") — must equal DLEQ_DOMAIN in threshold-elgamal.ts
    bytes32 internal constant DLEQ_DOMAIN = keccak256("paperguard:v2:dleq:bn254");

    error PrecompileFailed();

    function isIdentity(uint256[2] memory a) internal pure returns (bool) {
        return a[0] == 0 && a[1] == 0;
    }

    /// @notice True if `a` is a valid non-identity point on y^2 = x^3 + 3 (G1 has cofactor 1).
    function isOnCurve(uint256[2] memory a) internal pure returns (bool) {
        if (a[0] >= P || a[1] >= P || isIdentity(a)) return false;
        uint256 lhs = mulmod(a[1], a[1], P);
        uint256 rhs = addmod(mulmod(mulmod(a[0], a[0], P), a[0], P), 3, P);
        return lhs == rhs;
    }

    function add(uint256[2] memory a, uint256[2] memory b) internal view returns (uint256[2] memory r) {
        uint256[4] memory input = [a[0], a[1], b[0], b[1]];
        bool ok;
        assembly {
            ok := staticcall(gas(), 0x06, input, 0x80, r, 0x40)
        }
        if (!ok) revert PrecompileFailed();
    }

    function mul(uint256[2] memory a, uint256 s) internal view returns (uint256[2] memory r) {
        uint256[3] memory input = [a[0], a[1], s];
        bool ok;
        assembly {
            ok := staticcall(gas(), 0x07, input, 0x60, r, 0x40)
        }
        if (!ok) revert PrecompileFailed();
    }

    function neg(uint256[2] memory a) internal pure returns (uint256[2] memory) {
        if (isIdentity(a)) return a;
        return [a[0], P - (a[1] % P)];
    }

    function generator() internal pure returns (uint256[2] memory) {
        return [GX, GY];
    }

    /**
     * @notice Verifies that log_G(pk) == log_U(d) using proof (c, z):
     *         A1 = z·G − c·pk, A2 = z·U − c·d, c == keccak256(DOMAIN, G, pk, U, d, A1, A2) mod q.
     */
    function verifyDleq(
        uint256[2] memory pk,
        uint256[2] memory u,
        uint256[2] memory d,
        uint256 c,
        uint256 z
    ) internal view returns (bool) {
        if (c >= Q || z >= Q) return false;
        if (!isOnCurve(pk) || !isOnCurve(u) || !isOnCurve(d)) return false;
        uint256[2] memory g = generator();
        uint256[2] memory a1 = add(mul(g, z), neg(mul(pk, c)));
        uint256[2] memory a2 = add(mul(u, z), neg(mul(d, c)));
        bytes32 h = keccak256(
            abi.encodePacked(
                DLEQ_DOMAIN,
                g[0], g[1],
                pk[0], pk[1],
                u[0], u[1],
                d[0], d[1],
                a1[0], a1[1],
                a2[0], a2[1]
            )
        );
        return uint256(h) % Q == c;
    }
}
