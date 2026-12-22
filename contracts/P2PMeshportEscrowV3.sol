// SPDX-License-Identifier: MIT
// ⚠️ Deploy with EVM VERSION: paris — Arc Testnet does not support PUSH0 (solc 0.8.20's default target is Shanghai). See contracts/README.md.
pragma solidity 0.8.20;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title P2PMeshportEscrowV3
 * @notice V3 = V2 unchanged, plus an optional AUTO-ACCEPT OPERATOR per offer
 * (see "Auto-accept" below): the seller names an operator (MeshPort's
 * relayer) in the same transaction that deposits, and the operator can then
 * register trades against that offer the moment a buyer orders - no seller
 * tap needed. The operator can ONLY register trades within the seller's own
 * per-trade limits and cancel UNPAID trades after the payment window; it can
 * never release, refund, withdraw, or move value. Release stays seller-only
 * (or the unchanged dispute path).
 *
 * V2 notes follow.
 * @notice Security-hardened replacement for P2PMeshportEscrow.sol. Fixes
 * three real, exploitable issues found in that contract during a review
 * requested for this exact purpose, and adds the INVESTIGATOR tier that
 * was previously missing entirely (only PAUSER/ADMIN existed).
 *
 * ── Currency note ─────────────────────────────────────────────────────────
 * USDC is Arc's NATIVE currency (see arcService.ts's own comment on this) —
 * not an ERC-20 token on this chain. There is nothing to `approve()` and no
 * ERC-20 contract to wrap with SafeERC20; every value-moving function here
 * uses `payable`/`msg.value`/`.call{value: amount}("")`, which for native
 * currency IS the correct, safe mechanism — this is not a shortcut around
 * SafeERC20, it's simply the right primitive for what this chain actually
 * moves. Follows checks-effects-interactions throughout: every accounting
 * update (state transitions, `remaining` balances) happens BEFORE the
 * external call that sends value, and ReentrancyGuard (OpenZeppelin, not
 * hand-rolled) backstops every function that sends value.
 *
 * ── Vulnerability 1 (FIXED): first-depositor-wins offer hijack ───────────
 * The old contract assigned `seller = msg.sender` to whoever called
 * deposit() FIRST for a given offerKey, with no way to know in advance
 * whether that caller was actually the legitimate seller. Since offerKey
 * was just `keccak256(offerId)`, and the deposit transaction is visible in
 * the mempool before it's mined, an attacker watching for a pending
 * deposit could front-run it with a higher gas price, depositing a tiny
 * amount first and claiming that offerKey's seller slot for themselves —
 * permanently locking the real seller out of their own offer.
 *
 * Fix (V3): the contract derives the key itself, on-chain, from the
 * caller: deposit(offerId) uses offerKeyOf(offerId, msg.sender) =
 * keccak256(abi.encode(offerId, msg.sender)). A deposit can therefore only
 * ever create or top up the CALLER's own key - an attacker depositing the
 * same offerId lands under a different key entirely. (V2 left this to the
 * app: it trusted whatever offerKey the caller passed, so anyone who
 * computed the seller's key could still deposit under it first.)
 *
 * ── Vulnerability 2 (FIXED): release() trusted caller-supplied buyer/amount ──
 * The old release(offerKey, tradeKey, buyer, amount) took buyer and amount
 * as PLAIN FUNCTION ARGUMENTS with no on-chain record of what they were
 * actually supposed to be — the contract just trusted whatever the caller
 * (seller, or admin during "dispute resolution") passed in. Combined with
 * `msg.sender == admin` being accepted on the SAME unrestricted function,
 * this meant admin could call release() with ANY offerKey, ANY buyer
 * address, and ANY amount up to that offer's remaining balance — a
 * complete, unrestricted drain path hiding behind what looked like a
 * normal release function.
 *
 * Fix: trades are now registered on-chain BEFORE they can be released.
 * registerTrade() (seller-only, called once when a trade is accepted —
 * see createTrade() in p2pService.ts) stores buyer/amount/offerKey
 * authoritatively in a Trade struct. release(tradeKey) now takes ONLY the
 * tradeKey and reads buyer/amount/seller from that stored struct — there
 * is no code path anywhere in this contract where a caller supplies the
 * buyer or amount directly for a real transfer.
 *
 * ── Vulnerability 3 (FIXED): admin could unilaterally force-release any trade ──
 * The old contract's `msg.sender == admin` bypass on release() let admin
 * move funds on ANY trade at ANY time with no investigation step and no
 * per-trade restriction — admin was, in effect, a second unrestricted
 * seller for every offer in the contract. There was also no INVESTIGATOR
 * tier at all.
 *
 * Fix: normal release() is now STRICTLY seller-only — admin has no path
 * through it at all. Disputed funds only move through the sequence this
 * contract enforces on-chain: PAUSER freezes a specific trade -->
 * INVESTIGATOR investigates that SAME trade and records an outcome (does
 * NOT move funds) --> ADMIN resolves that SAME investigated trade via
 * adminResolve(tradeKey), which reads the recorded outcome/buyer/amount
 * from storage and can only ever act on the one trade whose key is passed
 * in. There is no function anywhere that lets admin choose an arbitrary
 * recipient, an arbitrary amount, or move an entire offer's/the contract's
 * balance in one call.
 *
 * ── Role hierarchy (revised: strict separation, not promotion) ────────────
 * Four categories — ADMIN, PAUSER, INVESTIGATOR, and ROLE MANAGER SIGNER —
 * are MUTUALLY EXCLUSIVE on-chain: no single address may ever hold more
 * than one of them at the same time. An earlier version of this contract
 * required a promotion chain (Pauser -> Investigator -> Admin, each tier a
 * superset of the one below), which meant every Investigator was also
 * necessarily a Pauser, and every Admin was also necessarily an
 * Investigator (and therefore a Pauser too). That is now considered a
 * WEAKER separation of duties, not a stronger one — it guaranteed the same
 * address always accumulated every role below it. This version instead
 * requires every grant (addPauser/addInvestigator/transferAdmin/
 * proposeSignerRotation, all enforced again at execution time in
 * _executeRoleProposal) to target an address holding NONE of the other
 * three categories, and acceptAdmin() re-verifies this at acceptance time
 * too, not just at nomination time. Membership in each category is 100%
 * EXPLICIT — admin has no implicit pause/investigate power; every
 * privilege grant is its own visible on-chain event, with no silent
 * bypass:
 *   - PAUSER: pause()/unpause(), freezeTrade()/unfreezeTrade(),
 *     freezeOffer()/unfreezeOffer(). Cannot move a single unit of value,
 *     cannot investigate, cannot resolve anything.
 *   - INVESTIGATOR: investigate() a FROZEN trade, recording an outcome
 *     (release or refund). Cannot move value, cannot bypass the freeze
 *     step, cannot resolve — investigating only makes a trade eligible for
 *     ADMIN to resolve, it never moves funds itself.
 *   - ADMIN: adminResolve() an INVESTIGATED trade (and only that one,
 *     using only its stored data), plus the two-step admin handover. No
 *     withdrawAll/sweep/drain function exists anywhere in this contract —
 *     admin's fund-moving power is scoped to one already-investigated
 *     trade at a time, forever.
 *   - ROLE MANAGER SIGNER: one of the 3 fixed addresses that vote on every
 *     role change (see the role-management section below). Cannot pause,
 *     investigate, or resolve anything itself.
 *
 * ── Trust assumption worth stating plainly ────────────────────────────────
 * The contract enforces that Admin, Pauser, Investigator, and Role Manager
 * Signer are always four disjoint sets of addresses, and that each dispute
 * follows Freeze -> Investigate -> Resolve by three addresses that are
 * each individually different for that specific trade (see the
 * `frozenBy`/`investigatedBy` checks in investigate()/adminResolve()). It
 * CANNOT verify that four DIFFERENT humans hold those four kinds of keys
 * day to day — nothing stops one operator from controlling multiple
 * addresses, each separately granted a different single role (this
 * contract only ever sees addresses, never people). Real separation of
 * duties is an operational control (who is actually given which key), not
 * something a smart contract can verify about the humans behind addresses.
 * What this contract DOES guarantee is that no single ROLE — Pauser alone,
 * Investigator alone, or even Admin alone without the trade first being
 * frozen and investigated — can move funds by itself, AND that no single
 * address can ever be enrolled in more than one of these roles at once.
 *
 * ── Post-launch addition: cancelTrade() ───────────────────────────────────
 * registerTrade() reserves funds the instant a trade is confirmed
 * on-chain; before cancelTrade() existed, a registered trade whose
 * counterparty simply never completed their side (most commonly: buyer
 * never pays) had NO way back to available balance short of the full
 * Pauser -> Investigator -> Admin dispute sequence — appropriate for a
 * real dispute, absurd overhead for a routine timeout. cancelTrade() lets
 * the trade's own SELLER release their own already-reserved-but-abandoned
 * trade directly, with no new privileged role and no path to move funds
 * to anyone but back into the seller's own offer. See cancelTrade()'s own
 * comment below for the full reasoning.
 */
contract P2PMeshportEscrowV3 is ReentrancyGuard {
    enum EscrowState { None, Active }
    // Cancelled added post-launch (see cancelTrade() below) — distinct from
    // Refunded, which only ever results from ADMIN's adminResolve(). A
    // seller-initiated cancelTrade() never involves a Pauser/Investigator/
    // Admin at all, so giving it its own terminal state keeps that
    // distinction visible on-chain and in every event/getter, instead of
    // silently reusing Refunded for a fundamentally different code path.
    enum TradeState { None, Active, Frozen, Investigated, Released, Refunded, Cancelled }

    struct OfferEscrow {
        address seller;
        uint256 remaining;
        // SECURITY FIX: sum of amounts committed to currently-Active
        // (registered but not yet Released/Refunded) trades against this
        // offer. Frozen/Investigated trades still count as reserved — a
        // dispute in progress is not "available" either.
        //
        // Root cause this fixes: registerTrade() used to only CHECK
        // `amount <= e.remaining` without ever reducing `remaining` — so
        // e.remaining stayed at its full deposited value even after a
        // trade was registered against part of it. withdrawRemaining()
        // then withdrew the FULL e.remaining, including money already
        // promised to a registered trade's buyer. A seller could deposit
        // 100, register a 70 trade, then immediately withdrawRemaining()
        // the full 100 — draining the real balance to 0 while the 70
        // trade sat Active, unreleasable forever (release()'s own
        // `t.amount <= e.remaining` check would then correctly revert,
        // but only AFTER the seller had already walked away with funds
        // that were never theirs to take).
        //
        // Fix: `available = remaining - reserved` is the only amount a
        // NEW trade can be registered against or a seller can withdraw.
        // `reserved` invariant: 0 <= reserved <= remaining, maintained by
        // every function that touches it (registerTrade increments,
        // release/adminResolve-release/adminResolve-refund all decrement).
        uint256 reserved;
        EscrowState state;
        bool frozen; // offer-level freeze (PAUSER) — blocks new deposits/trades, independent of any single trade's own freeze
        // ── V3 auto-accept (all set by the seller only; operator 0 = off) ──
        address operator;  // may register trades for this offer and cancel unpaid ones after the window
        uint256 minTrade;  // per-trade limits the operator must respect (wei)
        uint256 maxTrade;
    }

    struct Trade {
        bytes32 offerKey;
        address seller;
        address buyer;
        uint256 amount;
        TradeState state;
        bool investigatedApproveRelease; // recorded by INVESTIGATOR; only meaningful once state == Investigated
        address frozenBy;       // the PAUSER who froze this trade — recorded so investigate() can require a different address
        address investigatedBy; // the INVESTIGATOR who investigated it — recorded so adminResolve() can require a different address
        address resolvedBy;
        // Buyer has told the contract they paid the fiat (markPaid). From
        // then on the seller can no longer cancel — only release, or a dispute.
        bool buyerPaid;
        uint64 registeredAt;
    }

    // A seller may cancel an unpaid trade only after the buyer has had this
    // long to pay. Stops "buyer pays, seller cancels a second later and
    // withdraws" — the buyer marks the trade paid (gas-free, by signature)
    // the moment they've paid, which blocks the seller's cancel for good.
    uint64 public constant SELLER_CANCEL_AFTER = 30 minutes;

    // After the buyer marks the trade paid, the seller should release within
    // this window. If they do not, a PAUSER may force-freeze the trade (even
    // without an explicit dispute raised by either party) so the full
    // Freeze -> Investigate -> Resolve path can run. This prevents a
    // malicious or unresponsive seller from holding confirmed-paid funds
    // locked indefinitely: the buyer's only recourse was previously to hope
    // admin noticed, since `release()` is seller-only and the dispute flow
    // requires a Pauser to freeze first.
    //
    // This does NOT change who can release: only the seller (via release())
    // or admin after a full dispute resolution (adminResolve()) can actually
    // move funds to the buyer. This ONLY lets a Pauser freeze the trade
    // once the window has elapsed, enabling the dispute pipeline to proceed.
    uint64 public constant SELLER_RELEASE_TIMEOUT = 24 hours;

    mapping(bytes32 => OfferEscrow) public escrows;
    mapping(bytes32 => Trade) public trades;

    // FIX (stuck payout): USDC owed to a buyer whose payout couldn't be sent
    // when their trade was released (Arc reverts a native send to a
    // blocklisted address; a contract buyer may reject it). The trade still
    // finishes - it never sits stuck in Active/Investigated - and the buyer
    // pulls the amount later with withdrawOwed(). Already removed from its
    // offer's `remaining`, so no seller withdrawal can ever touch it.
    mapping(address => uint256) public owedToBuyer;

    // Gas kept back from a buyer payout call, so a buyer contract that burns
    // all forwarded gas can't make the release itself run out of gas.
    uint256 private constant PAYOUT_GAS_RESERVE = 50_000;
    // Least gas a payout call is always given. Without this a release sent
    // with too little gas (e.g. a gas estimate that found the cheaper
    // "record as owed" path) would skip paying a normal wallet.
    uint256 private constant PAYOUT_MIN_GAS = 50_000;

    address public admin;
    address public pendingAdmin;

    // Mutually exclusive with Investigator/Admin/Role-Manager-Signer — see the role-hierarchy note above.
    //
    // SECURITY FIX (separation of duties): `admin` used to be implicitly
    // both a pauser AND an investigator (isPauser/isInvestigator returned
    // true for admin automatically), which meant a SINGLE compromised or
    // malicious admin key could freeze -> investigate -> resolve the same
    // trade completely alone — no independent second reviewer required at
    // any step, defeating the entire point of splitting this into three
    // tiers. Role membership is now 100% explicit: admin has NO pause or
    // investigate power until it is EXPLICITLY granted via addPauser/
    // addInvestigator, exactly like any other address, producing a visible
    // on-chain event either way. This does mean a fresh deployment has
    // ZERO pausers until the deployer calls addPauser at least once (see
    // the deploy script) — a deliberate trade-off: an explicit, auditable
    // bootstrapping step is safer than a silent, permanent admin bypass.
    mapping(address => bool) public isPauserRole;
    mapping(address => bool) public isInvestigatorRole;

    bool public paused;

    event Deposited(bytes32 indexed offerKey, address indexed seller, uint256 amount, uint256 newRemaining);
    event TradeRegistered(bytes32 indexed offerKey, bytes32 indexed tradeKey, address indexed seller, address buyer, uint256 amount);
    event Released(bytes32 indexed offerKey, bytes32 indexed tradeKey, address indexed buyer, uint256 amount);
    event PayoutDeferred(bytes32 indexed tradeKey, address indexed buyer, uint256 amount);
    event OwedWithdrawn(address indexed buyer, uint256 amount);
    // `cancelledBy`: the seller, the buyer (cancelTradeFor) or the offer's operator.
    event TradeCancelled(bytes32 indexed offerKey, bytes32 indexed tradeKey, address indexed cancelledBy, address seller, uint256 amount);
    event Withdrawn(bytes32 indexed offerKey, address indexed seller, uint256 amount);
    event AutoAcceptSet(bytes32 indexed offerKey, address indexed operator, uint256 minTrade, uint256 maxTrade);
    event TradeFrozen(bytes32 indexed tradeKey, address indexed by);
    event TradeUnfrozen(bytes32 indexed tradeKey, address indexed by);
    event OfferFrozen(bytes32 indexed offerKey, address indexed by);
    event OfferUnfrozen(bytes32 indexed offerKey, address indexed by);
    event Investigated(bytes32 indexed tradeKey, address indexed by, bool approveRelease);
    event AdminResolvedRelease(bytes32 indexed offerKey, bytes32 indexed tradeKey, address indexed buyer, uint256 amount, address admin_);
    event AdminResolvedRefund(bytes32 indexed offerKey, bytes32 indexed tradeKey, address indexed seller, uint256 amount, address admin_);
    event AdminTransferInitiated(address indexed currentAdmin, address indexed pendingAdmin_);
    event AdminTransferred(address indexed previousAdmin, address indexed newAdmin);
    event PauserAdded(address indexed account, address indexed by);
    event PauserRemoved(address indexed account, address indexed by);
    event InvestigatorAdded(address indexed account, address indexed by);
    event InvestigatorRemoved(address indexed account, address indexed by);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event RoleProposalCreated(uint256 indexed proposalId, RoleAction action, address target, address indexed proposer);
    event RoleProposalConfirmed(uint256 indexed proposalId, address indexed signer, uint256 confirmations);
    event RoleProposalApproved(uint256 indexed proposalId, uint256 executableAfter);
    event RoleProposalCancelVoted(uint256 indexed proposalId, address indexed signer, uint256 votes);
    event RoleProposalCancelled(uint256 indexed proposalId, address indexed by);
    event RoleProposalExecuted(uint256 indexed proposalId);
    event SignerRotated(uint256 indexed signerIndex, address indexed oldSigner, address indexed newSigner);

    modifier onlyAdmin() {
        require(msg.sender == admin, "P2PEscrowV3: caller is not admin");
        _;
    }

    modifier onlyPauser() {
        require(isPauser(msg.sender), "P2PEscrowV3: caller is not a pauser");
        _;
    }

    modifier onlyInvestigator() {
        require(isInvestigator(msg.sender), "P2PEscrowV3: caller is not an investigator");
        _;
    }

    modifier whenNotPaused() {
        require(!paused, "P2PEscrowV3: contract is paused");
        _;
    }

    /// `_roleManagerSigners` must be three DISTINCT, non-zero addresses —
    /// this is the "2-of-3 independent security authority" that governs
    /// every Pauser/Investigator/Admin role change from this point on (see
    /// the role-management section below). Deliberately NOT the same
    /// address as `admin` by requirement — see deploy-p2p-meshport-
    /// escrow-v2.cjs, which enforces this at deployment time too.
    ///
    /// Nothing is auto-granted here — not even to the deployer. The
    /// contract starts with ZERO pausers/investigators; the role manager
    /// signers must submit and confirm the first real proposals themselves
    /// (2 of the 3 signing off), the exact same governed path every later
    /// role change uses. No implicit bootstrap bypass, ever.
    constructor(address[3] memory _roleManagerSigners) {
        admin = msg.sender;
        for (uint256 i = 0; i < 3; i++) {
            require(_roleManagerSigners[i] != address(0), "P2PEscrowV3: zero role manager signer");
            require(_roleManagerSigners[i] != admin, "P2PEscrowV3: role manager signer cannot be admin");
            for (uint256 j = i + 1; j < 3; j++) {
                require(_roleManagerSigners[i] != _roleManagerSigners[j], "P2PEscrowV3: role manager signers must be distinct");
            }
            roleManagerSigners[i] = _roleManagerSigners[i];
            isRoleManagerSigner[_roleManagerSigners[i]] = true;
        }
    }

    function isPauser(address account) public view returns (bool) {
        return isPauserRole[account];
    }

    function isInvestigator(address account) public view returns (bool) {
        return isInvestigatorRole[account];
    }

    // ── Deposits ──────────────────────────────────────────────────────────
    // See the file-header note: the key is derived from msg.sender here, so
    // "first depositor becomes seller" can only ever be the key's own seller.

    /// The escrow key is always derived on-chain from the caller: a deposit can
    /// only ever create or top up the caller's OWN offer, so nobody can claim
    /// another seller's key first (front-run) and lock them out of it.
    function offerKeyOf(bytes32 offerId, address seller) public pure returns (bytes32) {
        return keccak256(abi.encode(offerId, seller));
    }

    function deposit(bytes32 offerId) external payable whenNotPaused {
        _deposit(offerKeyOf(offerId, msg.sender));
    }

    // ── Auto-accept (V3) ─────────────────────────────────────────────────
    // The seller lets `operator` start trades on this offer for them, each
    // between minTrade and maxTrade. Done in the deposit transaction itself
    // (depositWithAutoAccept) or later (setAutoAccept); operator 0 turns it
    // off. Only the offer's seller can set it - nobody else can name an
    // operator for someone else's escrow.
    function depositWithAutoAccept(bytes32 offerId, address operator, uint256 minTrade, uint256 maxTrade) external payable whenNotPaused {
        bytes32 offerKey = offerKeyOf(offerId, msg.sender);
        _deposit(offerKey);
        _setAutoAccept(offerKey, operator, minTrade, maxTrade);
    }

    function setAutoAccept(bytes32 offerKey, address operator, uint256 minTrade, uint256 maxTrade) external whenNotPaused {
        _setAutoAccept(offerKey, operator, minTrade, maxTrade);
    }

    function _setAutoAccept(bytes32 offerKey, address operator, uint256 minTrade, uint256 maxTrade) internal {
        OfferEscrow storage e = escrows[offerKey];
        require(e.state == EscrowState.Active, "P2PEscrowV3: no active escrow for this offer");
        require(msg.sender == e.seller, "P2PEscrowV3: not the offer's seller");
        require(operator != e.seller, "P2PEscrowV3: seller cannot be its own operator");
        if (operator != address(0)) require(minTrade > 0 && minTrade <= maxTrade, "P2PEscrowV3: invalid trade limits");
        e.operator = operator;
        e.minTrade = operator == address(0) ? 0 : minTrade;
        e.maxTrade = operator == address(0) ? 0 : maxTrade;
        emit AutoAcceptSet(offerKey, operator, e.minTrade, e.maxTrade);
    }

    function _deposit(bytes32 offerKey) internal {
        require(msg.value > 0, "P2PEscrowV3: zero deposit");
        OfferEscrow storage e = escrows[offerKey];
        require(!e.frozen, "P2PEscrowV3: offer is frozen");
        if (e.state == EscrowState.None) {
            e.seller = msg.sender;
            e.state = EscrowState.Active;
        } else {
            require(e.seller == msg.sender, "P2PEscrowV3: not offer owner");
        }
        e.remaining += msg.value;
        emit Deposited(offerKey, msg.sender, msg.value, e.remaining);
    }

    // ── Trade registration — the fix for vulnerability 2 ────────────────
    // Called once by the offer's seller when a trade is accepted, BEFORE
    // any release can happen. This is what makes buyer/amount authoritative
    // on-chain data instead of caller-supplied parameters trusted at
    // release time.

    function registerTrade(bytes32 tradeKey, bytes32 offerKey, address buyer, uint256 amount)
        external
        whenNotPaused
    {
        OfferEscrow storage e = escrows[offerKey];
        require(e.state == EscrowState.Active, "P2PEscrowV3: no active escrow for this offer");
        require(!e.frozen, "P2PEscrowV3: offer is frozen");
        // The seller, or (V3) the seller's own auto-accept operator within
        // the seller's per-trade limits.
        bool byOperator = e.operator != address(0) && msg.sender == e.operator;
        require(msg.sender == e.seller || byOperator, "P2PEscrowV3: only the offer's seller can register a trade");
        if (byOperator) {
            require(amount >= e.minTrade && amount <= e.maxTrade, "P2PEscrowV3: amount outside the seller's limits");
            require(buyer != e.seller, "P2PEscrowV3: seller cannot buy from themselves");
        }
        require(trades[tradeKey].state == TradeState.None, "P2PEscrowV3: trade key already used");
        require(buyer != address(0), "P2PEscrowV3: zero buyer address");
        // Available = remaining minus whatever's already committed to
        // other active/frozen/investigated trades — NOT gross remaining.
        // See OfferEscrow.reserved's own comment for why this distinction
        // is the entire fix for the reservation bug.
        uint256 available = e.remaining - e.reserved;
        require(amount > 0 && amount <= available, "P2PEscrowV3: invalid trade amount");

        e.reserved += amount;
        trades[tradeKey] = Trade({
            offerKey: offerKey, seller: e.seller, buyer: buyer, amount: amount,
            state: TradeState.Active, investigatedApproveRelease: false,
            frozenBy: address(0), investigatedBy: address(0), resolvedBy: address(0),
            buyerPaid: false, registeredAt: uint64(block.timestamp)
        });
        emit TradeRegistered(offerKey, tradeKey, e.seller, buyer, amount);
    }

    // ── Normal release — seller-only, no privileged approval, ever ──────
    // This is the fix for vulnerability 3's admin bypass: there is no
    // `msg.sender == admin` branch here at all. Disputed funds can ONLY
    // move through freeze --> investigate --> adminResolve below.

    function release(bytes32 tradeKey) external whenNotPaused nonReentrant {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Active, "P2PEscrowV3: trade not active (frozen, already resolved, or unknown)");
        require(msg.sender == t.seller, "P2PEscrowV3: only the trade's seller can release it");

        OfferEscrow storage e = escrows[t.offerKey];
        require(t.amount <= e.remaining, "P2PEscrowV3: trade amount exceeds remaining escrow");

        t.state = TradeState.Released;
        e.remaining -= t.amount;
        e.reserved -= t.amount;
        _payBuyer(tradeKey, t.buyer, t.amount);
        emit Released(t.offerKey, tradeKey, t.buyer, t.amount);
    }

    /// Sends a released trade's USDC to its buyer. If the send fails it is
    /// recorded in owedToBuyer instead of reverting, so the release (and the
    /// trade) always completes. The call copies no return data (no
    /// return-data bomb) and keeps PAYOUT_GAS_RESERVE back for the rest.
    function _payBuyer(bytes32 tradeKey, address buyer, uint256 amount) private {
        uint256 g = gasleft();
        require(g >= PAYOUT_GAS_RESERVE + PAYOUT_MIN_GAS, "P2PEscrowV3: not enough gas to pay the buyer");
        uint256 forward = g - PAYOUT_GAS_RESERVE;
        bool sent;
        assembly { sent := call(forward, buyer, amount, 0, 0, 0, 0) }
        if (!sent) {
            owedToBuyer[buyer] += amount;
            emit PayoutDeferred(tradeKey, buyer, amount);
        }
    }

    /// A buyer collects USDC whose payout couldn't be sent at release time.
    /// Only to the buyer's own address: a blocklisted buyer stays unable to
    /// collect until Circle lifts the block, which is the intended outcome.
    function withdrawOwed() external whenNotPaused nonReentrant {
        uint256 amount = owedToBuyer[msg.sender];
        require(amount > 0, "P2PEscrowV3: nothing owed to this address");
        owedToBuyer[msg.sender] = 0;
        (bool sent, ) = payable(msg.sender).call{value: amount}("");
        require(sent, "P2PEscrowV3: owed transfer failed");
        emit OwedWithdrawn(msg.sender, amount);
    }

    // ── Seller-initiated cancel — the fix for the "abandoned trade" gap ──
    // Added post-launch: registerTrade() reserves `amount` against the
    // offer (e.reserved += amount) the moment a trade is confirmed
    // on-chain, but until this function existed there was NO way for the
    // seller to ever get that reservation back if the counterparty simply
    // never completed their side (buyer never paid, on a sell-offer
    // trade). The only paths that could move a registered trade forward
    // were release() (pays the buyer — wrong when they never paid) or the
    // full PAUSER -> INVESTIGATOR -> ADMIN dispute flow, which is
    // appropriate for a genuine dispute but absurd overhead for a routine
    // timeout. Every off-chain "expired" trade before this fix left its
    // reserved amount permanently stuck, unrecoverable without an admin
    // manually running that three-role sequence for each one.
    //
    // Deliberately narrow and safe to add without touching any other
    // function's behavior: seller-only (only the person whose money it is
    // can reclaim it — this is NOT a new admin/backend power), only ever
    // acts on ONE already-registered Active trade at a time, moves no
    // value anywhere (the reservation is simply released back to the
    // offer's own available balance via e.reserved -=, exactly like
    // adminResolve's refund branch already does), and cannot be called on
    // a trade that's Frozen/Investigated/Released/Refunded/Cancelled
    // already — a live dispute always takes priority and can't be
    // sidestepped by the seller cancelling out from under it.
    // Buyer protection: once the buyer has marked the trade paid, the seller
    // can't cancel it (release or dispute only); an unpaid trade can be
    // cancelled by the seller only after SELLER_CANCEL_AFTER. The buyer may
    // always walk away from a trade they haven't paid.
    function cancelTrade(bytes32 tradeKey) external whenNotPaused nonReentrant {
        _cancelTrade(tradeKey, msg.sender);
    }

    /// V3: gas-free cancel for the buyer (same pattern as markPaidFor): the
    /// buyer signs cancelDigest(tradeKey) and anyone submits it.
    function cancelTradeFor(bytes32 tradeKey, bytes calldata signature) external whenNotPaused nonReentrant {
        address who = _recoverEthSigned(cancelDigest(tradeKey), signature);
        require(who == trades[tradeKey].buyer, "P2PEscrowV3: only the trade's buyer can sign a cancel");
        _cancelTrade(tradeKey, who);
    }

    function cancelDigest(bytes32 tradeKey) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), block.chainid, keccak256("MESHPORT_P2P_CANCEL"), tradeKey));
    }

    // Seller or buyer as before; V3 adds the offer's operator, under exactly
    // the seller's rule (unpaid and past the payment window) - so an order
    // the buyer abandoned frees the seller's escrow without the seller.
    function _cancelTrade(bytes32 tradeKey, address who) internal {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Active, "P2PEscrowV3: trade not active (frozen, already resolved, or unknown)");
        OfferEscrow storage e = escrows[t.offerKey];
        bool byOperator = e.operator != address(0) && who == e.operator;
        require(who == t.seller || who == t.buyer || byOperator, "P2PEscrowV3: only the trade's seller or buyer can cancel it");
        require(!t.buyerPaid, "P2PEscrowV3: buyer marked this trade paid - release it or open a dispute");
        if (who != t.buyer) {
            require(block.timestamp >= uint256(t.registeredAt) + SELLER_CANCEL_AFTER, "P2PEscrowV3: the buyer's payment window is still open");
        }

        t.state = TradeState.Cancelled;
        e.reserved -= t.amount;
        emit TradeCancelled(t.offerKey, tradeKey, who, t.seller, t.amount);
    }

    // ── Buyer marks the trade paid ───────────────────────────────────────
    event BuyerMarkedPaid(bytes32 indexed tradeKey, address indexed buyer);

    function markPaid(bytes32 tradeKey) external whenNotPaused {
        _markPaid(tradeKey, msg.sender);
    }

    /// Gas-free for the buyer (who often holds no USDC yet): they sign
    /// markPaidDigest(tradeKey) and anyone (MeshPort's relayer) submits it.
    function markPaidFor(bytes32 tradeKey, bytes calldata signature) external whenNotPaused {
        _markPaid(tradeKey, _recoverEthSigned(markPaidDigest(tradeKey), signature));
    }

    // "\x19Ethereum Signed Message:\n32" + digest, recovered with the usual
    // malleability checks (low-s, v in {27,28}). Same as OpenZeppelin's
    // ECDSA.recover, inlined because that version needs a newer compiler.
    function _recoverEthSigned(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        require(sig.length == 65, "P2PEscrowV3: bad signature length");
        bytes32 r; bytes32 s_; uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s_ := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        require(v == 27 || v == 28, "P2PEscrowV3: bad signature v");
        require(uint256(s_) <= 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0, "P2PEscrowV3: bad signature s");
        address signer = ecrecover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest)), v, r, s_);
        require(signer != address(0), "P2PEscrowV3: invalid signature");
        return signer;
    }

    function markPaidDigest(bytes32 tradeKey) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), block.chainid, keccak256("MESHPORT_P2P_MARK_PAID"), tradeKey));
    }

    function _markPaid(bytes32 tradeKey, address who) internal {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Active, "P2PEscrowV3: trade not active (frozen, already resolved, or unknown)");
        require(who == t.buyer, "P2PEscrowV3: only the trade's buyer can mark it paid");
        if (!t.buyerPaid) {
            t.buyerPaid = true;
            emit BuyerMarkedPaid(tradeKey, who);
        }
    }

    // ── Seller withdrawal — seller's own AVAILABLE balance only, never
    // funds already committed to a registered trade. No admin bypass —
    // see the file header on "admin does not get a generic withdrawal
    // capability."

    function withdrawRemaining(bytes32 offerKey) external whenNotPaused nonReentrant {
        OfferEscrow storage e = escrows[offerKey];
        require(e.state == EscrowState.Active, "P2PEscrowV3: no active escrow for this offer");
        require(!e.frozen, "P2PEscrowV3: offer is frozen");
        require(msg.sender == e.seller, "P2PEscrowV3: not the offer's seller");
        // Only the AVAILABLE portion — reserved funds (committed to
        // registered trades still Active/Frozen/Investigated) are never
        // withdrawable. This is the core fix: the seller cannot walk away
        // with money already promised to a buyer via a registered trade.
        uint256 amount = e.remaining - e.reserved;
        require(amount > 0, "P2PEscrowV3: nothing available to withdraw (funds are reserved for active trades or already withdrawn)");
        e.remaining -= amount;
        (bool sent, ) = payable(e.seller).call{value: amount}("");
        require(sent, "P2PEscrowV3: withdrawal transfer failed");
        emit Withdrawn(offerKey, e.seller, amount);
    }

    // ── PAUSER tier — freezing only, never moves value ───────────────────

    /// Forcibly freeze a trade where the buyer has already marked it paid but
    /// the seller has not released within SELLER_RELEASE_TIMEOUT. A Pauser
    /// may call this to escalate the stale trade to the Freeze -> Investigate
    /// -> AdminResolve pipeline, giving the buyer a dispute path instead of
    /// indefinitely locked funds.
    ///
    /// Distinct from freezeTrade() (which requires no precondition on payment
    /// status) — this variant specifically documents and enforces the "seller
    /// went silent after receiving payment" escalation path.
    ///
    /// Security: this does NOT move funds and does NOT change who can release.
    /// It is structurally identical to freezeTrade() in effect; the separate
    /// name and timeout check are intentional documentation and enforcement.
    function forceFreezeStalePaidTrade(bytes32 tradeKey) external onlyPauser {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Active, "P2PEscrowV3: trade not active");
        require(t.buyerPaid, "P2PEscrowV3: buyer has not marked this trade paid");
        require(
            block.timestamp >= uint256(t.registeredAt) + SELLER_RELEASE_TIMEOUT,
            "P2PEscrowV3: seller release window has not elapsed yet"
        );
        t.state = TradeState.Frozen;
        t.frozenBy = msg.sender;
        emit TradeFrozen(tradeKey, msg.sender);
    }

    function freezeTrade(bytes32 tradeKey) external onlyPauser {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Active, "P2PEscrowV3: trade not active");
        t.state = TradeState.Frozen;
        t.frozenBy = msg.sender;
        emit TradeFrozen(tradeKey, msg.sender);
    }

    /// Lets a pauser undo a mistaken freeze BEFORE an investigator has acted — reverts the trade back to Active. Once investigate() has run, only adminResolve() can move the trade forward; a pauser can no longer unilaterally reopen it.
    ///
    /// SECURITY FIX: clear frozenBy on unfreeze so that if the same trade is
    /// later re-frozen by a different pauser, the independence check in
    /// investigate() uses the most recent freezer — not a stale address from
    /// a prior freeze that was undone. Without this, an address that froze a
    /// trade, then had it unfrozen, could be granted Investigator after the
    /// fact and investigate() would reject the correct independent investigator
    /// as if the stale address's constraint still applied.
    function unfreezeTrade(bytes32 tradeKey) external onlyPauser {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Frozen, "P2PEscrowV3: trade not frozen");
        t.state = TradeState.Active;
        t.frozenBy = address(0);
        emit TradeUnfrozen(tradeKey, msg.sender);
    }

    /// Freezes an entire offer — blocks new deposits and new trade registrations against it (e.g. a seller under review), without touching trades already registered before the freeze.
    function freezeOffer(bytes32 offerKey) external onlyPauser {
        require(escrows[offerKey].state == EscrowState.Active, "P2PEscrowV3: no active escrow for this offer");
        escrows[offerKey].frozen = true;
        emit OfferFrozen(offerKey, msg.sender);
    }

    function unfreezeOffer(bytes32 offerKey) external onlyPauser {
        escrows[offerKey].frozen = false;
        emit OfferUnfrozen(offerKey, msg.sender);
    }

    function pause() external onlyPauser {
        require(!paused, "P2PEscrowV3: already paused");
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyPauser {
        require(paused, "P2PEscrowV3: not paused");
        paused = false;
        emit Unpaused(msg.sender);
    }

    // ── INVESTIGATOR tier — records an outcome, never moves value ───────

    /// Investigates a FROZEN trade and records the recommended outcome. Does not move any funds — only ADMIN's adminResolve() below actually transfers value, and only after this has run for that exact tradeKey.
    ///
    /// SECURITY FIX (independent review): requires the investigator to be a
    /// DIFFERENT address from whoever froze this specific trade. Pauser and
    /// Investigator are now mutually exclusive roles (see the role-hierarchy
    /// note in the file header), so this can only ever fire if the SAME
    /// address held Pauser at freeze time and was later re-granted
    /// Investigator after Pauser was revoked from it — kept as defense in
    /// depth for that historical-overlap case, not because both roles could
    /// be held simultaneously. Without this check, that operator could
    /// freeze a trade and later "investigate" it themselves, with no independent
    /// second reviewer ever having looked at it — defeating the entire
    /// point of a separate investigation step.
    function investigate(bytes32 tradeKey, bool approveRelease) external onlyInvestigator {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Frozen, "P2PEscrowV3: trade must be frozen before investigation");
        require(msg.sender != t.frozenBy, "P2PEscrowV3: investigator must be different from the pauser who froze this trade");
        t.state = TradeState.Investigated;
        t.investigatedApproveRelease = approveRelease;
        t.investigatedBy = msg.sender;
        emit Investigated(tradeKey, msg.sender, approveRelease);
    }

    // ── ADMIN tier — resolves ONE already-investigated trade, using ONLY
    // that trade's own stored data. This is the entire fix for
    // vulnerability 3: there is no parameter here admin can use to choose
    // an arbitrary recipient or amount, and no function anywhere in this
    // contract that touches more than one trade's escrowed funds at a time.
    //
    // SECURITY FIX (independent review, continued): admin must also be
    // different from both the investigator AND the pauser who touched this
    // specific trade. A single admin address is inherently the ultimate
    // authority (it grants every other role), so this cannot force THREE
    // truly distinct humans — but it does force three distinct ON-CHAIN
    // ADDRESSES to have acted on this specific trade before funds move,
    // closing the "one key does everything for one dispute" gap even when
    // that key happens to hold multiple roles.

    function adminResolve(bytes32 tradeKey) external onlyAdmin nonReentrant {
        Trade storage t = trades[tradeKey];
        require(t.state == TradeState.Investigated, "P2PEscrowV3: trade must be investigated before admin can resolve it");
        require(msg.sender != t.investigatedBy, "P2PEscrowV3: admin must be different from this trade's investigator");
        require(msg.sender != t.frozenBy, "P2PEscrowV3: admin must be different from this trade's pauser");

        OfferEscrow storage e = escrows[t.offerKey];
        require(t.amount <= e.remaining, "P2PEscrowV3: trade amount exceeds remaining escrow");

        t.resolvedBy = msg.sender;

        if (t.investigatedApproveRelease) {
            t.state = TradeState.Released;
            e.remaining -= t.amount;
            e.reserved -= t.amount;
            _payBuyer(tradeKey, t.buyer, t.amount);
            emit AdminResolvedRelease(t.offerKey, tradeKey, t.buyer, t.amount, msg.sender);
        } else {
            // Refund: the amount was never removed from e.remaining (only
            // release()/adminResolve-release do that), so "refunding"
            // simply releases the RESERVATION and restores the trade to a
            // resolved-refunded state — the funds were never actually
            // debited from the offer's escrow in the first place, they
            // just stop being earmarked for this specific trade. The
            // seller can withdraw them via withdrawRemaining() same as
            // any other un-reserved balance, now that e.reserved no
            // longer counts this trade's amount against availability.
            t.state = TradeState.Refunded;
            e.reserved -= t.amount;
            emit AdminResolvedRefund(t.offerKey, tradeKey, t.seller, t.amount, msg.sender);
        }
    }

    // ── Role management — NOT admin-controlled. See "Admin must not
    // unilaterally destroy separation of duties" in the file header.
    //
    // SECURITY FIX (role-manager multisig): addPauser/removePauser/
    // addInvestigator/removeInvestigator/transferAdmin used to be
    // onlyAdmin — meaning ADMIN alone could grant itself new pauser/
    // investigator addresses, remove existing ones, or hand admin to
    // anyone already an investigator, all unilaterally. Even with the
    // per-dispute independence checks elsewhere in this contract, a
    // unilateral admin could still quietly reshape WHO holds every role
    // over time with no independent check on that power itself.
    //
    // Fix: every role-management action now requires a 2-of-3 proposal
    // among three fixed, independent ROLE MANAGER signers set once at
    // deployment (see the constructor) — a genuinely separate authority
    // from admin/pauser/investigator, not a "dashboard admin." Any ONE
    // signer proposes (which counts as their own confirmation); a SECOND,
    // DIFFERENT signer must separately confirm before the change executes.
    // No single signer — including one who is also the escrow's admin —
    // can push a role change through alone.
    //
    // Deliberately NOT itself an arbitrary-fund-mover: this multisig can
    // only ever call the 5 role-management actions below (add/remove
    // pauser, add/remove investigator, transfer/cancel admin) — it has no
    // path to release, refund, or withdraw a single unit of escrowed USDC.

    enum RoleAction { AddPauser, RemovePauser, AddInvestigator, RemoveInvestigator, TransferAdmin, CancelAdminTransfer, RotateSigner }

    /**
     * SECURITY ADDITION: 2-hour timelock on every privileged role/
     * governance CHANGE — who holds Pauser/Investigator/Admin/Role-Manager
     * status. Deliberately does NOT apply to the OPERATIONAL actions those
     * roles perform (freezeTrade, investigate, adminResolve all remain
     * immediate) — only to changing WHO can perform them. This gives any
     * observer (the affected roles, an off-chain monitor, the UI) a fixed
     * 2-hour window to notice and react to a governance change before it
     * takes effect, without touching the dispute-resolution speed at all.
     *
     * Deliberately a FLAT delay applied uniformly to every RoleAction,
     * including RotateSigner — a compromised Role Manager slot being
     * rotated out is exactly the kind of change that benefits most from a
     * visible waiting period, not the one to exempt.
     */
    uint256 public constant TIMELOCK_DELAY = 2 hours;

    struct RoleProposal {
        RoleAction action;
        address target;
        uint256 signerIndex; // only meaningful for RotateSigner — which of the 3 fixed slots (0/1/2) to replace
        uint256 confirmations; // as of the last confirmation; getRoleProposal() returns the live count
        bool executed;
        bool cancelled;
        // 0 until 2-of-3 confirmations are reached; then set to
        // (confirmation-time + TIMELOCK_DELAY). A 3rd confirmation never
        // moves it, and nothing can shorten it. The one case where it is
        // set again: a confirming signer was rotated out, which took the
        // proposal back below 2 current confirmations, and a new
        // confirmation then approved it afresh, so the full delay restarts.
        uint256 executableAfter;
    }

    address[3] public roleManagerSigners;
    mapping(address => bool) public isRoleManagerSigner;
    mapping(uint256 => RoleProposal) public roleProposals;
    mapping(uint256 => mapping(address => bool)) public roleProposalConfirmedBy;
    mapping(uint256 => mapping(address => bool)) public roleProposalCancelVotedBy;
    uint256 public roleProposalCount;
    uint256 public constant ROLE_CONFIRMATIONS_REQUIRED = 2;
    uint256 public constant ROLE_CANCEL_VOTES_REQUIRED = 2;

    modifier onlyRoleManagerSigner() {
        require(isRoleManagerSigner[msg.sender], "P2PEscrowV3: caller is not a role manager signer");
        _;
    }

    /// SECURITY FIX (phantom proposals): an id that was never created reads as
    /// an all-zero struct, i.e. "AddPauser, target 0". Without this check a
    /// signer could confirm ids that don't exist yet, which left them marked
    /// as already confirmed when the real proposal later took that id.
    modifier onlyExistingProposal(uint256 proposalId) {
        require(proposalId < roleProposalCount, "P2PEscrowV3: proposal does not exist");
        _;
    }

    /// Step 1: any role manager signer proposes a change — this counts as their own confirmation (1 of 2).
    function proposeRoleChange(RoleAction action, address target) external onlyRoleManagerSigner returns (uint256 proposalId) {
        require(action != RoleAction.RotateSigner, "P2PEscrowV3: use proposeSignerRotation for this action");
        if (action != RoleAction.CancelAdminTransfer) {
            require(target != address(0), "P2PEscrowV3: zero address");
        }
        proposalId = roleProposalCount++;
        roleProposals[proposalId] = RoleProposal({ action: action, target: target, signerIndex: 0, confirmations: 0, executed: false, cancelled: false, executableAfter: 0 });
        emit RoleProposalCreated(proposalId, action, target, msg.sender);
        _confirmRoleProposal(proposalId);
    }

    /**
     * SECURITY FIX (role-manager rotation): lets the 2-of-3 role manager
     * multisig itself replace one of the 3 fixed signer slots — e.g. a key
     * was lost or compromised, or a signer needs to change for
     * operational reasons. This goes through the EXACT same 2-of-3
     * proposal/confirm flow as every other role change; ADMIN has no
     * special power here and cannot rotate signers alone (or at all —
     * admin was never a role manager signer to begin with unless
     * separately granted that specific role too).
     *
     * Rejects: signerIndex out of range, zero address, and any address
     * that's ALREADY one of the 3 current signers (no duplicate slots —
     * a rotation that made two slots the same address would silently
     * turn this into a 2-of-2-effectively-1 multisig).
     */
    function proposeSignerRotation(uint256 signerIndex, address newSigner) external onlyRoleManagerSigner returns (uint256 proposalId) {
        require(signerIndex < 3, "P2PEscrowV3: signer index out of range");
        require(newSigner != address(0), "P2PEscrowV3: zero address");
        require(!isRoleManagerSigner[newSigner], "P2PEscrowV3: address is already a role manager signer");
        // Proactive — same reasoning as the duplicate-signer check above,
        // fails fast before wasting a signature. Re-checked again in
        // _executeRoleProposal regardless, since state can change during
        // the 2-hour timelock between propose and execute.
        require(newSigner != admin, "P2PEscrowV3: target is Admin");
        require(!isPauserRole[newSigner] && !isInvestigatorRole[newSigner], "P2PEscrowV3: target already holds a Pauser/Investigator role");
        proposalId = roleProposalCount++;
        roleProposals[proposalId] = RoleProposal({
            action: RoleAction.RotateSigner, target: newSigner, signerIndex: signerIndex,
            confirmations: 0, executed: false, cancelled: false, executableAfter: 0
        });
        emit RoleProposalCreated(proposalId, RoleAction.RotateSigner, newSigner, msg.sender);
        _confirmRoleProposal(proposalId);
    }

    /**
     * Step 2: a DIFFERENT role manager signer confirms. Once confirmations
     * reach ROLE_CONFIRMATIONS_REQUIRED, this starts the 2-hour timelock —
     * it does NOT execute the change itself anymore (see
     * executeRoleProposal below for the actual execution step, which can
     * only succeed once TIMELOCK_DELAY has elapsed since this moment).
     * Extra confirmations beyond the threshold (a 3rd signer, etc.) are
     * harmless no-ops as far as the timelock goes — executableAfter is
     * only set by a confirmation that REACHES the threshold.
     *
     * SECURITY FIX (stale confirmations): only CURRENT signers'
     * confirmations count, here and again at execution. A confirmation from
     * a signer who was rotated out used to keep counting, so a removed
     * (e.g. compromised) signer's proposal needed only one more vote.
     */
    function confirmRoleChange(uint256 proposalId) external onlyRoleManagerSigner onlyExistingProposal(proposalId) {
        RoleProposal storage p = roleProposals[proposalId];
        require(!p.executed, "P2PEscrowV3: proposal already executed");
        require(!p.cancelled, "P2PEscrowV3: proposal was cancelled");
        _confirmRoleProposal(proposalId);
    }

    /// How many of the 3 current signers are marked in `voted`.
    function _countCurrentSigners(mapping(address => bool) storage voted) internal view returns (uint256 count) {
        for (uint256 i = 0; i < 3; i++) {
            if (voted[roleManagerSigners[i]]) count++;
        }
    }

    /// When the proposal becomes executable, or 0 if it is not approved by 2 current signers.
    function _approvedExecutableAfter(uint256 proposalId) internal view returns (uint256) {
        if (_countCurrentSigners(roleProposalConfirmedBy[proposalId]) < ROLE_CONFIRMATIONS_REQUIRED) return 0;
        return roleProposals[proposalId].executableAfter;
    }

    function _confirmRoleProposal(uint256 proposalId) internal {
        RoleProposal storage p = roleProposals[proposalId];
        require(!roleProposalConfirmedBy[proposalId][msg.sender], "P2PEscrowV3: already confirmed by this signer");
        roleProposalConfirmedBy[proposalId][msg.sender] = true;
        uint256 count = _countCurrentSigners(roleProposalConfirmedBy[proposalId]);
        p.confirmations = count;
        emit RoleProposalConfirmed(proposalId, msg.sender, count);
        // `count == REQUIRED` means this confirmation crossed the threshold,
        // including a re-approval after a rotation, which restarts the delay.
        if (count >= ROLE_CONFIRMATIONS_REQUIRED && (p.executableAfter == 0 || count == ROLE_CONFIRMATIONS_REQUIRED)) {
            p.executableAfter = block.timestamp + TIMELOCK_DELAY;
            emit RoleProposalApproved(proposalId, p.executableAfter);
        }
    }

    /**
     * Step 3 (new): executes a proposal that has already reached 2-of-3
     * approval AND whose 2-hour timelock has elapsed. Gated to role
     * manager signers (same as every other governance entry point here) —
     * not open to arbitrary callers — but the CONTENT of what executes is
     * entirely fixed by the already-stored proposal; the caller cannot
     * influence target/action/amount in any way at this step, they can
     * only trigger the already-approved, already-timestamped change.
     *
     * A single role manager signer calling this alone is not a bypass of
     * 2-of-3 — 2 signers who are still signers now must have confirmed.
     * If a confirmer was rotated out during the timelock, the proposal is
     * no longer approved until another current signer confirms it.
     */
    function executeRoleProposal(uint256 proposalId) external onlyRoleManagerSigner onlyExistingProposal(proposalId) {
        RoleProposal storage p = roleProposals[proposalId];
        require(!p.executed, "P2PEscrowV3: proposal already executed");
        require(!p.cancelled, "P2PEscrowV3: proposal was cancelled");
        uint256 executableAfter = _approvedExecutableAfter(proposalId);
        require(executableAfter != 0, "P2PEscrowV3: proposal has not reached required confirmations yet");
        require(block.timestamp >= executableAfter, "P2PEscrowV3: timelock has not elapsed yet");
        _executeRoleProposal(proposalId);
    }

    /**
     * Votes to cancel a still-pending proposal. It is cancelled once
     * ROLE_CANCEL_VOTES_REQUIRED (2) current signers have voted, so
     * cancelling takes the same 2-of-3 agreement as approving.
     *
     * SECURITY FIX (single-signer veto): one non-confirming signer used to be
     * able to cancel alone. A single compromised signer could therefore kill
     * every proposal before its 2nd confirmation, including the RotateSigner
     * proposal meant to remove them.
     *
     * - Only a signer who has NOT confirmed may vote: a confirmer has already
     *   voted in favour. A signer who voted to cancel may still confirm.
     * - Voting closes once 2-of-3 have approved and the timelock is running.
     *   To undo an approved change, execute it and propose the inverse.
     * - Votes are counted over the CURRENT signer slots, so a vote cast by a
     *   signer who has since been rotated out no longer counts.
     */
    function cancelRoleProposal(uint256 proposalId) external onlyRoleManagerSigner onlyExistingProposal(proposalId) {
        RoleProposal storage p = roleProposals[proposalId];
        require(!p.executed, "P2PEscrowV3: proposal already executed");
        require(!p.cancelled, "P2PEscrowV3: already cancelled");
        require(_approvedExecutableAfter(proposalId) == 0, "P2PEscrowV3: proposal already approved, cannot cancel");
        require(!roleProposalConfirmedBy[proposalId][msg.sender], "P2PEscrowV3: confirmer cannot cancel their own confirmation");
        require(!roleProposalCancelVotedBy[proposalId][msg.sender], "P2PEscrowV3: already voted to cancel");
        roleProposalCancelVotedBy[proposalId][msg.sender] = true;

        uint256 votes = _countCurrentSigners(roleProposalCancelVotedBy[proposalId]);
        emit RoleProposalCancelVoted(proposalId, msg.sender, votes);
        if (votes >= ROLE_CANCEL_VOTES_REQUIRED) {
            p.cancelled = true;
            emit RoleProposalCancelled(proposalId, msg.sender);
        }
    }

    /**
     * SECURITY FIX (no duplicate roles, ever — strict separation, not a
     * promotion chain): nothing on-chain used to stop the 2-of-3 role
     * managers from voting to grant Pauser/Investigator to the current
     * Admin, hand Admin to an existing Role Manager Signer, rotate a Role
     * Manager Signer slot to an address that already holds Admin/Pauser/
     * Investigator, or — the specific gap this fix closes — grant
     * Investigator to an address that already holds Pauser (or vice
     * versa), since the earlier version of this contract actually
     * REQUIRED that overlap (see the role-hierarchy note in the file
     * header for why that was weaker, not stronger, separation of duties).
     * Every branch below now requires the target to hold NONE of the
     * other three categories before this specific grant can execute.
     * Deliberately does NOT touch the per-dispute independence checks in
     * investigate()/adminResolve() (a different, already-enforced
     * property), and does NOT re-litigate TransferAdmin targeting the
     * CURRENT admin (a structurally pointless no-op, not a new hazard —
     * see this file's own test suite for why that stays unblocked).
     */
    function _executeRoleProposal(uint256 proposalId) internal {
        RoleProposal storage p = roleProposals[proposalId];
        p.executed = true;
        address target = p.target;

        if (p.action == RoleAction.AddPauser) {
            require(target != admin, "P2PEscrowV3: target is Admin");
            require(!isRoleManagerSigner[target], "P2PEscrowV3: target is a Role Manager Signer");
            require(!isInvestigatorRole[target], "P2PEscrowV3: target already holds Investigator role");
            isPauserRole[target] = true;
            emit PauserAdded(target, address(this));
        } else if (p.action == RoleAction.RemovePauser) {
            // No longer cascades into removing Investigator: Pauser and
            // Investigator are mutually exclusive at grant time now, so a
            // target here can never hold both roles simultaneously.
            isPauserRole[target] = false;
            emit PauserRemoved(target, address(this));
        } else if (p.action == RoleAction.AddInvestigator) {
            require(target != admin, "P2PEscrowV3: target is Admin");
            require(!isRoleManagerSigner[target], "P2PEscrowV3: target is a Role Manager Signer");
            require(!isPauserRole[target], "P2PEscrowV3: target already holds Pauser role");
            isInvestigatorRole[target] = true;
            emit InvestigatorAdded(target, address(this));
        } else if (p.action == RoleAction.RemoveInvestigator) {
            isInvestigatorRole[target] = false;
            emit InvestigatorRemoved(target, address(this));
        } else if (p.action == RoleAction.TransferAdmin) {
            require(!isRoleManagerSigner[target], "P2PEscrowV3: target is a Role Manager Signer");
            require(!isPauserRole[target] && !isInvestigatorRole[target], "P2PEscrowV3: target already holds a Pauser/Investigator role");
            pendingAdmin = target;
            emit AdminTransferInitiated(admin, target);
        } else if (p.action == RoleAction.CancelAdminTransfer) {
            pendingAdmin = address(0);
        } else if (p.action == RoleAction.RotateSigner) {
            // Re-check for duplicates at EXECUTION time, not just at
            // proposal time — state can change between the two (e.g. a
            // different rotation executing first), and a stale check here
            // could let two slots end up holding the same address, which
            // would silently weaken this from a real 2-of-3 down to
            // effectively 2-of-2 (or worse).
            require(!isRoleManagerSigner[target], "P2PEscrowV3: address is already a role manager signer");
            require(target != admin, "P2PEscrowV3: target is Admin");
            require(!isPauserRole[target] && !isInvestigatorRole[target], "P2PEscrowV3: target already holds a Pauser/Investigator role");
            address oldSigner = roleManagerSigners[p.signerIndex];
            isRoleManagerSigner[oldSigner] = false;
            roleManagerSigners[p.signerIndex] = target;
            isRoleManagerSigner[target] = true;
            emit SignerRotated(p.signerIndex, oldSigner, target);
        }
        emit RoleProposalExecuted(proposalId);
    }

    /// confirmations and executableAfter reflect CURRENT signers only: if a confirmer was rotated out and fewer than 2 remain, executableAfter reads 0 (pending again).
    function getRoleProposal(uint256 proposalId) external view returns (
        RoleAction action, address target, uint256 signerIndex, uint256 confirmations, bool executed, bool cancelled, uint256 executableAfter
    ) {
        RoleProposal storage p = roleProposals[proposalId];
        return (p.action, p.target, p.signerIndex, _countCurrentSigners(roleProposalConfirmedBy[proposalId]), p.executed, p.cancelled, _approvedExecutableAfter(proposalId));
    }

    /// True only once 2-of-3 has been reached AND the 2-hour timelock has elapsed AND it hasn't already been executed or cancelled — i.e. exactly when executeRoleProposal() would succeed.
    function isRoleProposalExecutable(uint256 proposalId) external view returns (bool) {
        RoleProposal storage p = roleProposals[proposalId];
        uint256 executableAfter = _approvedExecutableAfter(proposalId);
        return !p.executed && !p.cancelled && executableAfter != 0 && block.timestamp >= executableAfter;
    }

    // ── Admin handover — the final acceptance step is unchanged: only the
    // nominated address itself can accept, exactly as before. What changed
    // is who can NOMINATE that address in the first place (the role
    // manager multisig above, not admin unilaterally).

    function acceptAdmin() external {
        require(msg.sender == pendingAdmin, "P2PEscrowV3: caller is not the pending admin");
        // SECURITY FIX: re-verify the separation requirement AT ACCEPTANCE
        // time, not just when the role managers nominated this address.
        // Without this, the sequence nominated as pending admin -> later
        // (separately) granted Pauser or Investigator before calling
        // acceptAdmin() -> acceptAdmin() still succeeding would let one
        // address end up holding Admin plus another role, defeating the
        // strict separation this contract is supposed to enforce at every
        // step, not just at nomination time.
        require(!isPauserRole[msg.sender] && !isInvestigatorRole[msg.sender], "P2PEscrowV3: pending admin holds a Pauser/Investigator role");
        // SECURITY FIX: also re-verify that pendingAdmin has not been made a
        // Role Manager Signer in the interval between TransferAdmin executing
        // and acceptAdmin() being called. _executeRoleProposal already checks
        // this at nomination time, but a RotateSigner proposal that executes
        // AFTER the TransferAdmin nomination could still create an Admin +
        // RoleManagerSigner overlap without this acceptance-time re-check.
        require(!isRoleManagerSigner[msg.sender], "P2PEscrowV3: pending admin is a Role Manager Signer");
        emit AdminTransferred(admin, pendingAdmin);
        admin = pendingAdmin;
        pendingAdmin = address(0);
    }

    // ── Views ─────────────────────────────────────────────────────────────

    /// GROSS remaining — total real value still held for this offer, including amounts reserved for active/frozen/investigated trades. Deliberately unchanged in meaning from before this fix (existing client/Supabase callers rely on this exact semantic for "does the contract still hold funds for this bucket at all"). Use getAvailable() for "how much could a NEW trade be registered for, or the seller withdraw."
    function getRemaining(bytes32 offerKey) external view returns (uint256) {
        return escrows[offerKey].remaining;
    }

    /// How much of this offer's remaining balance is committed to currently-Active/Frozen/Investigated trades — never withdrawable by the seller, never available for a new registerTrade() call.
    function getReserved(bytes32 offerKey) external view returns (uint256) {
        return escrows[offerKey].reserved;
    }

    /// The actual withdrawable/registerable amount: remaining minus reserved. This is the number that matters for "can the seller take this out" and "can a new trade be registered for X" — getRemaining() alone answers neither question correctly post-fix.
    function getAvailable(bytes32 offerKey) external view returns (uint256) {
        OfferEscrow storage e = escrows[offerKey];
        return e.remaining - e.reserved;
    }

    function getSeller(bytes32 offerKey) external view returns (address) {
        return escrows[offerKey].seller;
    }

    function getTrade(bytes32 tradeKey) external view returns (
        bytes32 offerKey, address seller, address buyer, uint256 amount,
        TradeState state, bool investigatedApproveRelease, address frozenBy, address investigatedBy, address resolvedBy
    ) {
        Trade storage t = trades[tradeKey];
        return (t.offerKey, t.seller, t.buyer, t.amount, t.state, t.investigatedApproveRelease, t.frozenBy, t.investigatedBy, t.resolvedBy);
    }

    /// Buyer-protection fields, kept out of getTrade() so its ABI is unchanged.
    function getTradePayment(bytes32 tradeKey) external view returns (bool buyerPaid, uint64 registeredAt) {
        Trade storage t = trades[tradeKey];
        return (t.buyerPaid, t.registeredAt);
    }
}
