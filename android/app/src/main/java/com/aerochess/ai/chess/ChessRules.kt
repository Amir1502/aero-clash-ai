package com.aerochess.ai.chess

import kotlin.math.abs

data class FenValidation(
    val valid: Boolean,
    val reason: String? = null
)

data class ChessBoardState(
    val board: CharArray, // 64 squares: index 0 = a8 .. 63 = h1
    val turn: Char,       // 'w' or 'b'
    val castling: String, // e.g. "KQkq" or "-"
    val epSquare: String, // e.g. "e3" or "-"
    val halfmove: Int,
    val fullmove: Int
) {
    fun copy(): ChessBoardState = ChessBoardState(
        board = board.copyOf(),
        turn = turn,
        castling = castling,
        epSquare = epSquare,
        halfmove = halfmove,
        fullmove = fullmove
    )
}

object ChessRules {
    const val START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

    fun squareToIndex(square: String): Int {
        if (square.length < 2) return -1
        val file = square[0] - 'a'
        val rank = square[1] - '1'
        if (file !in 0..7 || rank !in 0..7) return -1
        return (7 - rank) * 8 + file
    }

    fun indexToSquare(idx: Int): String {
        if (idx !in 0..63) return ""
        val file = idx % 8
        val rank = 7 - (idx / 8)
        return "${'a' + file}${'1' + rank}"
    }

    fun validateFen(fen: String?): FenValidation {
        if (fen.isNullOrBlank()) return FenValidation(false, "Пустой FEN")
        val parts = fen.trim().split(Regex("\\s+"))
        if (parts.size < 4) return FenValidation(false, "Неполный FEN")
        val ranks = parts[0].split('/')
        if (ranks.size != 8) return FenValidation(false, "Должно быть 8 горизонталей")
        var whiteKings = 0
        var blackKings = 0
        for (r in ranks) {
            var files = 0
            for (ch in r) {
                if (ch in '1'..'8') {
                    files += ch - '0'
                } else if (ch in "PNBRQKpnbrqk") {
                    files += 1
                    if (ch == 'K') whiteKings++
                    if (ch == 'k') blackKings++
                } else {
                    return FenValidation(false, "Недопустимый символ '$ch'")
                }
            }
            if (files != 8) return FenValidation(false, "Некорректная длина горизонтали")
        }
        if (whiteKings != 1 || blackKings != 1) {
            return FenValidation(false, "Должно быть ровно по 1 королю")
        }
        if (parts[1] != "w" && parts[1] != "b") {
            return FenValidation(false, "Некорректная очередь хода")
        }
        return FenValidation(true)
    }

    fun parseFen(fen: String): ChessBoardState? {
        if (!validateFen(fen).valid) return null
        val parts = fen.trim().split(Regex("\\s+"))
        val board = CharArray(64) { '.' }
        val ranks = parts[0].split('/')
        for (r in 0..7) {
            var f = 0
            for (ch in ranks[r]) {
                if (ch in '1'..'8') {
                    f += ch - '0'
                } else {
                    board[r * 8 + f] = ch
                    f++
                }
            }
        }
        return ChessBoardState(
            board = board,
            turn = parts[1][0],
            castling = parts.getOrElse(2) { "-" },
            epSquare = parts.getOrElse(3) { "-" },
            halfmove = parts.getOrElse(4) { "0" }.toIntOrNull() ?: 0,
            fullmove = parts.getOrElse(5) { "1" }.toIntOrNull() ?: 1
        )
    }

    fun serializeFen(state: ChessBoardState): String {
        val sb = StringBuilder()
        for (r in 0..7) {
            var empty = 0
            for (f in 0..7) {
                val ch = state.board[r * 8 + f]
                if (ch == '.') {
                    empty++
                } else {
                    if (empty > 0) {
                        sb.append(empty)
                        empty = 0
                    }
                    sb.append(ch)
                }
            }
            if (empty > 0) sb.append(empty)
            if (r < 7) sb.append('/')
        }
        sb.append(' ').append(state.turn)
        sb.append(' ').append(state.castling.ifEmpty { "-" })
        sb.append(' ').append(state.epSquare.ifEmpty { "-" })
        sb.append(' ').append(state.halfmove)
        sb.append(' ').append(state.fullmove)
        return sb.toString()
    }

    fun countPieces(fen: String): Int {
        val boardPart = fen.trim().substringBefore(' ')
        var count = 0
        for (ch in boardPart) {
            if (ch in "PNBRQKpnbrqk") count++
        }
        return count
    }

    fun isWhitePiece(ch: Char): Boolean = ch in 'A'..'Z'
    fun isBlackPiece(ch: Char): Boolean = ch in 'a'..'z'

    fun isOwnPiece(ch: Char, turn: Char): Boolean =
        if (turn == 'w') isWhitePiece(ch) else isBlackPiece(ch)

    fun isEnemyPiece(ch: Char, turn: Char): Boolean =
        if (turn == 'w') isBlackPiece(ch) else isWhitePiece(ch)

    fun pieceMaterialValue(ch: Char): Int = when (ch.lowercaseChar()) {
        'p' -> 1
        'n', 'b' -> 3
        'r' -> 5
        'q' -> 9
        'k' -> 100
        else -> 0
    }

    fun isSquareAttacked(state: ChessBoardState, sq: Int, byTurn: Char): Boolean {
        val r = sq / 8
        val f = sq % 8
        val board = state.board

        // Pawn attacks
        val pawnChar = if (byTurn == 'w') 'P' else 'p'
        val pawnDir = if (byTurn == 'w') 1 else -1 // attacker sits at r + pawnDir
        val pr = r + pawnDir
        if (pr in 0..7) {
            if (f - 1 >= 0 && board[pr * 8 + (f - 1)] == pawnChar) return true
            if (f + 1 <= 7 && board[pr * 8 + (f + 1)] == pawnChar) return true
        }

        // Knight attacks
        val knightChar = if (byTurn == 'w') 'N' else 'n'
        val knightOffsets = intArrayOf(-17, -15, -10, -6, 6, 10, 15, 17)
        for (off in knightOffsets) {
            val target = sq + off
            if (target in 0..63) {
                val tr = target / 8
                val tf = target % 8
                if (abs(tr - r) <= 2 && abs(tf - f) <= 2 && board[target] == knightChar) {
                    return true
                }
            }
        }

        // King attacks
        val kingChar = if (byTurn == 'w') 'K' else 'k'
        for (dr in -1..1) {
            for (df in -1..1) {
                if (dr == 0 && df == 0) continue
                val nr = r + dr
                val nf = f + df
                if (nr in 0..7 && nf in 0..7 && board[nr * 8 + nf] == kingChar) return true
            }
        }

        // Rook/Queen orthogonal rays
        val rookChar = if (byTurn == 'w') 'R' else 'r'
        val queenChar = if (byTurn == 'w') 'Q' else 'q'
        val orthoDirs = arrayOf(-1 to 0, 1 to 0, 0 to -1, 0 to 1)
        for ((dr, df) in orthoDirs) {
            var nr = r + dr
            var nf = f + df
            while (nr in 0..7 && nf in 0..7) {
                val p = board[nr * 8 + nf]
                if (p != '.') {
                    if (p == rookChar || p == queenChar) return true
                    break
                }
                nr += dr
                nf += df
            }
        }

        // Bishop/Queen diagonal rays
        val bishopChar = if (byTurn == 'w') 'B' else 'b'
        val diagDirs = arrayOf(-1 to -1, -1 to 1, 1 to -1, 1 to 1)
        for ((dr, df) in diagDirs) {
            var nr = r + dr
            var nf = f + df
            while (nr in 0..7 && nf in 0..7) {
                val p = board[nr * 8 + nf]
                if (p != '.') {
                    if (p == bishopChar || p == queenChar) return true
                    break
                }
                nr += dr
                nf += df
            }
        }

        return false
    }

    fun isInCheck(state: ChessBoardState, turn: Char): Boolean {
        val kingChar = if (turn == 'w') 'K' else 'k'
        val kingSq = state.board.indexOfFirst { it == kingChar }
        if (kingSq < 0) return false
        val opp = if (turn == 'w') 'b' else 'w'
        return isSquareAttacked(state, kingSq, opp)
    }

    fun applyUciMoveUnchecked(state: ChessBoardState, uci: String): ChessBoardState? {
        if (uci.length < 4) return null
        val from = squareToIndex(uci.substring(0, 2))
        val to = squareToIndex(uci.substring(2, 4))
        if (from < 0 || to < 0 || from == to) return null
        val piece = state.board[from]
        if (piece == '.' || !isOwnPiece(piece, state.turn)) return null

        val next = state.copy()
        val captured = next.board[to]
        val isPawn = piece.lowercaseChar() == 'p'
        val isKing = piece.lowercaseChar() == 'k'
        val isRook = piece.lowercaseChar() == 'r'

        // En passant capture
        val epIdx = if (state.epSquare != "-") squareToIndex(state.epSquare) else -1
        if (isPawn && to == epIdx && captured == '.') {
            val capSq = if (state.turn == 'w') to + 8 else to - 8
            if (capSq in 0..63) next.board[capSq] = '.'
        }

        next.board[from] = '.'
        var placed = piece
        if (isPawn && uci.length >= 5) {
            val promo = uci[4].lowercaseChar()
            if (promo in "qrbn") {
                placed = if (state.turn == 'w') promo.uppercaseChar() else promo
            }
        } else if (isPawn && ((state.turn == 'w' && to / 8 == 0) || (state.turn == 'b' && to / 8 == 7))) {
            placed = if (state.turn == 'w') 'Q' else 'q'
        }
        next.board[to] = placed

        // Castling rook move
        if (isKing && abs((to % 8) - (from % 8)) == 2) {
            val row = from / 8
            if (to % 8 == 6) { // O-O
                next.board[row * 8 + 5] = next.board[row * 8 + 7]
                next.board[row * 8 + 7] = '.'
            } else if (to % 8 == 2) { // O-O-O
                next.board[row * 8 + 3] = next.board[row * 8 + 0]
                next.board[row * 8 + 0] = '.'
            }
        }

        // Update castling rights
        var castling = state.castling
        if (castling != "-") {
            if (isKing) {
                castling = if (state.turn == 'w') {
                    castling.replace("K", "").replace("Q", "")
                } else {
                    castling.replace("k", "").replace("q", "")
                }
            }
            if (isRook || captured.lowercaseChar() == 'r') {
                if (from == 63 || to == 63) castling = castling.replace("K", "")
                if (from == 56 || to == 56) castling = castling.replace("Q", "")
                if (from == 7 || to == 7) castling = castling.replace("k", "")
                if (from == 0 || to == 0) castling = castling.replace("q", "")
            }
            if (castling.isEmpty()) castling = "-"
        }

        // Update en passant target
        val nextEp = if (isPawn && abs((to / 8) - (from / 8)) == 2) {
            indexToSquare((from + to) / 2)
        } else {
            "-"
        }

        val nextTurn = if (state.turn == 'w') 'b' else 'w'
        val nextHalf = if (isPawn || captured != '.') 0 else state.halfmove + 1
        val nextFull = if (state.turn == 'b') state.fullmove + 1 else state.fullmove

        return ChessBoardState(
            board = next.board,
            turn = nextTurn,
            castling = castling,
            epSquare = nextEp,
            halfmove = nextHalf,
            fullmove = nextFull
        )
    }

    fun applyUciMove(fen: String, uci: String): String? {
        val state = parseFen(fen) ?: return null
        val next = applyUciMoveUnchecked(state, uci) ?: return null
        if (isInCheck(next, state.turn)) return null
        return serializeFen(next)
    }

    fun generatePseudoLegalMoves(state: ChessBoardState): List<String> {
        val moves = mutableListOf<String>()
        val board = state.board
        val turn = state.turn
        val opp = if (turn == 'w') 'b' else 'w'
        val epIdx = if (state.epSquare != "-") squareToIndex(state.epSquare) else -1

        for (sq in 0..63) {
            val piece = board[sq]
            if (piece == '.' || !isOwnPiece(piece, turn)) continue
            val r = sq / 8
            val f = sq % 8
            val fromStr = indexToSquare(sq)
            when (piece.lowercaseChar()) {
                'p' -> {
                    val dir = if (turn == 'w') -1 else 1
                    val startRow = if (turn == 'w') 6 else 1
                    val promoRow = if (turn == 'w') 0 else 7
                    val nr = r + dir
                    if (nr in 0..7) {
                        val oneStep = nr * 8 + f
                        if (board[oneStep] == '.') {
                            val toStr = indexToSquare(oneStep)
                            if (nr == promoRow) {
                                for (p in charArrayOf('q', 'r', 'b', 'n')) moves.add("$fromStr$toStr$p")
                            } else {
                                moves.add("$fromStr$toStr")
                                if (r == startRow) {
                                    val twoStep = (r + 2 * dir) * 8 + f
                                    if (board[twoStep] == '.') {
                                        moves.add("$fromStr${indexToSquare(twoStep)}")
                                    }
                                }
                            }
                        }
                        for (df in intArrayOf(-1, 1)) {
                            val nf = f + df
                            if (nf in 0..7) {
                                val capSq = nr * 8 + nf
                                if (isEnemyPiece(board[capSq], turn) || capSq == epIdx) {
                                    val toStr = indexToSquare(capSq)
                                    if (nr == promoRow) {
                                        for (p in charArrayOf('q', 'r', 'b', 'n')) moves.add("$fromStr$toStr$p")
                                    } else {
                                        moves.add("$fromStr$toStr")
                                    }
                                }
                            }
                        }
                    }
                }
                'n' -> {
                    val jumps = arrayOf(-2 to -1, -2 to 1, -1 to -2, -1 to 2, 1 to -2, 1 to 2, 2 to -1, 2 to 1)
                    for ((dr, df) in jumps) {
                        val nr = r + dr
                        val nf = f + df
                        if (nr in 0..7 && nf in 0..7) {
                            val t = nr * 8 + nf
                            if (!isOwnPiece(board[t], turn)) moves.add("$fromStr${indexToSquare(t)}")
                        }
                    }
                }
                'b', 'r', 'q' -> {
                    val dirs = mutableListOf<Pair<Int, Int>>()
                    if (piece.lowercaseChar() != 'r') {
                        dirs.addAll(listOf(-1 to -1, -1 to 1, 1 to -1, 1 to 1))
                    }
                    if (piece.lowercaseChar() != 'b') {
                        dirs.addAll(listOf(-1 to 0, 1 to 0, 0 to -1, 0 to 1))
                    }
                    for ((dr, df) in dirs) {
                        var nr = r + dr
                        var nf = f + df
                        while (nr in 0..7 && nf in 0..7) {
                            val t = nr * 8 + nf
                            val occ = board[t]
                            if (occ == '.') {
                                moves.add("$fromStr${indexToSquare(t)}")
                            } else {
                                if (isEnemyPiece(occ, turn)) moves.add("$fromStr${indexToSquare(t)}")
                                break
                            }
                            nr += dr
                            nf += df
                        }
                    }
                }
                'k' -> {
                    for (dr in -1..1) {
                        for (df in -1..1) {
                            if (dr == 0 && df == 0) continue
                            val nr = r + dr
                            val nf = f + df
                            if (nr in 0..7 && nf in 0..7) {
                                val t = nr * 8 + nf
                                if (!isOwnPiece(board[t], turn)) moves.add("$fromStr${indexToSquare(t)}")
                            }
                        }
                    }
                    // Castling
                    val homeRow = if (turn == 'w') 7 else 0
                    val kStart = homeRow * 8 + 4
                    if (sq == kStart && !isSquareAttacked(state, kStart, opp)) {
                        val ksRight = if (turn == 'w') 'K' else 'k'
                        val qsRight = if (turn == 'w') 'Q' else 'q'
                        if (ksRight in state.castling &&
                            board[homeRow * 8 + 5] == '.' &&
                            board[homeRow * 8 + 6] == '.' &&
                            !isSquareAttacked(state, homeRow * 8 + 5, opp) &&
                            !isSquareAttacked(state, homeRow * 8 + 6, opp)
                        ) {
                            moves.add("$fromStr${indexToSquare(homeRow * 8 + 6)}")
                        }
                        if (qsRight in state.castling &&
                            board[homeRow * 8 + 3] == '.' &&
                            board[homeRow * 8 + 2] == '.' &&
                            board[homeRow * 8 + 1] == '.' &&
                            !isSquareAttacked(state, homeRow * 8 + 3, opp) &&
                            !isSquareAttacked(state, homeRow * 8 + 2, opp)
                        ) {
                            moves.add("$fromStr${indexToSquare(homeRow * 8 + 2)}")
                        }
                    }
                }
            }
        }
        return moves
    }

    fun generateLegalMoves(fen: String): List<String> {
        val state = parseFen(fen) ?: return emptyList()
        return generatePseudoLegalMoves(state).filter { uci ->
            val next = applyUciMoveUnchecked(state, uci)
            next != null && !isInCheck(next, state.turn)
        }
    }

    fun uciToSan(fen: String, uci: String): String {
        val state = parseFen(fen) ?: return uci
        if (uci.length < 4) return uci
        val fromSq = uci.substring(0, 2)
        val toSq = uci.substring(2, 4)
        val from = squareToIndex(fromSq)
        val to = squareToIndex(toSq)
        if (from < 0 || to < 0) return uci
        val piece = state.board[from]
        if (piece == '.') return uci

        val next = applyUciMoveUnchecked(state, uci) ?: return uci
        val opp = if (state.turn == 'w') 'b' else 'w'
        val givesCheck = isInCheck(next, opp)
        val checkSuffix = if (givesCheck) {
            val oppLegal = generateLegalMoves(serializeFen(next))
            if (oppLegal.isEmpty()) "#" else "+"
        } else ""

        if (piece.lowercaseChar() == 'k' && abs((to % 8) - (from % 8)) == 2) {
            val base = if (to % 8 == 6) "O-O" else "O-O-O"
            return "$base$checkSuffix"
        }

        val epIdx = if (state.epSquare != "-") squareToIndex(state.epSquare) else -1
        val isCapture = state.board[to] != '.' || (piece.lowercaseChar() == 'p' && to == epIdx)

        val sb = StringBuilder()
        if (piece.lowercaseChar() == 'p') {
            if (isCapture) sb.append(fromSq[0]).append('x')
            sb.append(toSq)
            if (uci.length >= 5) sb.append('=').append(uci[4].uppercaseChar())
        } else {
            sb.append(piece.uppercaseChar())
            // Disambiguation if another identical piece can move to the same square
            val peers = generateLegalMoves(fen).filter { cand ->
                cand.length >= 4 &&
                    cand.substring(2, 4) == toSq &&
                    cand.substring(0, 2) != fromSq &&
                    state.board[squareToIndex(cand.substring(0, 2))] == piece
            }
            if (peers.isNotEmpty()) {
                val sameFile = peers.any { it[0] == fromSq[0] }
                val sameRank = peers.any { it[1] == fromSq[1] }
                if (!sameFile) {
                    sb.append(fromSq[0])
                } else if (!sameRank) {
                    sb.append(fromSq[1])
                } else {
                    sb.append(fromSq)
                }
            }
            if (isCapture) sb.append('x')
            sb.append(toSq)
        }
        sb.append(checkSuffix)
        return sb.toString()
    }

    /**
     * Resolves a legal UCI move given the previous FEN and a set of changed squares
     * (used by MediaProjection Screen Capture detector).
     */
    fun matchMoveFromChangedSquares(prevFen: String, changedSquares: Set<String>): String? {
        if (changedSquares.size !in 2..4) return null
        val state = parseFen(prevFen) ?: return null
        val legal = generateLegalMoves(prevFen)
        val candidates = legal.filter { uci ->
            val fromSq = uci.substring(0, 2)
            val toSq = uci.substring(2, 4)
            val affected = mutableSetOf(fromSq, toSq)
            val piece = state.board[squareToIndex(fromSq)]
            val fromIdx = squareToIndex(fromSq)
            val toIdx = squareToIndex(toSq)

            // Castling affects 4 squares
            if (piece.lowercaseChar() == 'k' && abs((toIdx % 8) - (fromIdx % 8)) == 2) {
                val rankChar = fromSq[1]
                if (toSq[0] == 'g') {
                    affected.add("h$rankChar")
                    affected.add("f$rankChar")
                } else {
                    affected.add("a$rankChar")
                    affected.add("d$rankChar")
                }
            }
            // En passant affects 3 squares
            val epIdx = if (state.epSquare != "-") squareToIndex(state.epSquare) else -1
            if (piece.lowercaseChar() == 'p' && toIdx == epIdx && state.board[toIdx] == '.') {
                affected.add("${toSq[0]}${fromSq[1]}")
            }

            affected == changedSquares
        }
        // Prefer queen promotion if multiple promotions match
        return candidates.firstOrNull { it.length == 4 || it.endsWith("q") } ?: candidates.firstOrNull()
    }
}
