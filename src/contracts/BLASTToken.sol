// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @title BLASTToken - modelo de "rueda"
/// @notice Emisión acuñada por bloque (nunca desde un pozo finito), con halving
///         hasta una cola fija, tope duro de 42 M y quema del 50% de cada
///         comisión. Suministro neto = totalEmitted - totalBurned.
contract BLASTToken {
    string public name = "BLAST Network";
    string public symbol = "BLAST";
    uint8 public decimals = 18;

    // Bloques de 5 s → 6.307.200 bloques/año. Calendario:
    // año 1: 12 → año 2: 6 → año 3: 3 → año 4: 1,5 → año 5: 0,75 → cola 0,5
    uint256 public constant INITIAL_REWARD = 12 * 10**18;      // 12 BLAST
    uint256 public constant HALVING_INTERVAL = 6307200;        // bloques por era
    uint256 public constant TAIL_REWARD = 5 * 10**17;          // 0,5 BLAST, perpetuo
    uint256 public constant MAX_SUPPLY = 42_000_000 * 10**18;  // tope duro

    uint256 public constant FEE_BPS = 100;    // 1 % de comisión
    uint256 public constant BURN_BPS = 5000;  // 50 % de la comisión se quema

    uint256 public totalEmitted;
    uint256 public totalBurned;
    uint256 public feePool;
    uint256 public currentBlock;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Mined(address indexed miner, uint256 emission, uint256 poolPaid, uint256 blockNumber);
    event Burned(address indexed from, uint256 value);

    constructor() {
        // Sin premine: todo el suministro nace de la minería.
    }

    /// @notice Suministro neto: lo emitido menos lo quemado.
    function totalSupply() public view returns (uint256) {
        return totalEmitted - totalBurned;
    }

    /// @notice Lo que falta para llegar al tope de 42 M.
    function remainingSupply() public view returns (uint256) {
        return MAX_SUPPLY > totalEmitted ? MAX_SUPPLY - totalEmitted : 0;
    }

    /// @notice Emisión del próximo bloque: el calendario con halvings, recortado
    ///         por lo que quede hasta el tope. Al llegar al tope vale 0.
    function blockReward() public view returns (uint256) {
        uint256 era = currentBlock / HALVING_INTERVAL;
        uint256 calendario = era >= 64 ? TAIL_REWARD : INITIAL_REWARD >> era;
        if (calendario < TAIL_REWARD) calendario = TAIL_REWARD;

        uint256 restante = remainingSupply();
        return calendario < restante ? calendario : restante;
    }

    /// @notice Acuña el reward y paga el pozo de comisiones al minero.
    /// @dev En producción debe validarse PoW/PoS antes de acuñar.
    function mineBlock() public returns (uint256) {
        uint256 emission = blockReward();
        uint256 poolPaid = feePool;

        feePool = 0;
        totalEmitted += emission;
        balanceOf[msg.sender] += emission + poolPaid;
        currentBlock++;

        emit Mined(msg.sender, emission, poolPaid, currentBlock);
        emit Transfer(address(0), msg.sender, emission + poolPaid);
        return emission + poolPaid;
    }

    function transfer(address to, uint256 amount) public returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) public returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) public returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "Allowance exceeded");
        allowance[from][msg.sender] = allowed - amount;
        _transfer(from, to, amount);
        return true;
    }

    function burn(uint256 amount) public {
        require(balanceOf[msg.sender] >= amount, "Insufficient balance");
        balanceOf[msg.sender] -= amount;
        totalBurned += amount;
        emit Burned(msg.sender, amount);
        emit Transfer(msg.sender, address(0), amount);
    }

    /// @notice Estado económico completo de la rueda.
    function getTokenomics()
        public
        view
        returns (
            uint256 supply,
            uint256 emitted,
            uint256 burned,
            uint256 pool,
            uint256 nextReward
        )
    {
        return (totalSupply(), totalEmitted, totalBurned, feePool, blockReward());
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(to != address(0), "Transfer to zero address");

        uint256 fee = (amount * FEE_BPS) / 10_000;
        uint256 burned = (fee * BURN_BPS) / 10_000;

        require(balanceOf[from] >= amount + fee, "Insufficient balance for amount + fee");

        balanceOf[from] -= amount + fee;
        balanceOf[to] += amount;
        feePool += fee - burned;
        totalBurned += burned;

        emit Transfer(from, to, amount);
        if (burned > 0) {
            emit Burned(from, burned);
            emit Transfer(from, address(0), burned);
        }
    }
}
