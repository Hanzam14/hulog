import { t } from "../i18n";
import { Link } from "react-router-dom";
import {
  IconCheck,
  IconChevronRight,
  IconPlus,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import type { ViewProps } from "../components/shared";
import { byNewest, closed, name, tone } from "../components/shared";
import PendingPaymentActions from "../components/PendingPaymentActions";
import { ProofRefLine } from "../components/ProofRef";
import { abonoAmount, money, shortDate } from "../helpers";
import { rpc } from "../data";
import CycleCard from "../components/CycleCard";
import Proposal from "../components/Proposal";
import Payout from "../components/Payout";
import Tally from "../components/Tally";
import Avatar from "../components/Avatar";
import StreakChip from "../components/StreakChip";
import IponCard from "../components/IponCard";
import PersonalSavings, {
  PersonalSavingsHistory,
} from "../components/PersonalSavings";
import OutboxStrip from "../components/OutboxStrip";
import { isSoloMode } from "../solo";
import { isSoloCycle } from "../helpers";
import { liveWishlist, wantedCount } from "../wishlist";

const MAX_INLINE_CONFIRMATIONS = 2;

export default function Home(props: ViewProps) {
  const { data, user, run, busy } = props;
  const group = data.groups[0];
  const cycles = [...data.cycles].sort(byNewest);
  const live = cycles.find(
    (c) => c.status === "proposed" || (c.status === "accepted" && !closed(c)),
  );
  const c = live ?? cycles.find((c) => c.status === "accepted");
  const waiting = data.payments.filter(
    (p) =>
      p.status === "pending" &&
      !p.deleted_at &&
      !p.delete_proposed_by &&
      (p.last_edited_by ?? p.member_id) !== user,
  );
  const deleteProposedPayments = data.payments.filter(
    (p) =>
      !p.deleted_at && p.delete_proposed_by && p.delete_proposed_by !== user,
  );
  const deleteProposedRepayments = data.repayments.filter(
    (r) =>
      !r.deleted_at && r.delete_proposed_by && r.delete_proposed_by !== user,
  );

  const pendingContributions = (data.savingsContributions ?? []).filter(
    (sc) =>
      !sc.deleted_at &&
      sc.status === "pending" &&
      (sc.last_edited_by ?? sc.created_by) !== user,
  );
  const deleteProposedContributions = (data.savingsContributions ?? []).filter(
    (sc) =>
      !sc.deleted_at && sc.delete_proposed_by && sc.delete_proposed_by !== user,
  );
  const pendingAbono = (data.abonoEntries ?? []).filter(
    (ae) =>
      !ae.deleted_at &&
      ae.status === "pending" &&
      (ae.last_edited_by ?? ae.created_by) !== user,
  );
  const deleteProposedAbono = (data.abonoEntries ?? []).filter(
    (ae) =>
      !ae.deleted_at && ae.delete_proposed_by && ae.delete_proposed_by !== user,
  );

  const activeGoals = (data.savingsGoals ?? [])
    .filter(
      (g) =>
        (g.status === "proposed" && g.phase !== "expired") ||
        (g.status === "accepted" && !g.withdrawn_at),
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const wishlist = liveWishlist(data.wishlistItems);
  const partner = data.memberships.find(
    (m) => m.status === "active" && m.user_id !== user,
  );

  // Build confirmation items, separating urgent/blocked items from regular pending items
  const confirmItems: { key: string; urgent: boolean; node: ReactNode }[] = [];

  for (const p of waiting) {
    const cycle = data.cycles.find((cy) => cy.id === p.cycle_id);
    if (!cycle) continue;
    const allowed = cycle.phase !== "ended" || p.was_confirmed;
    const isUrgent = !allowed || cycle.phase === "settling";
    confirmItems.push({
      key: `pay-${p.id}`,
      urgent: isUrgent,
      node: (
        <div
          className={`sticker confirm${isUrgent ? " urgent" : ""}`}
          key={p.id}
        >
          <Avatar data={data} id={p.member_id} />
          <div>
            <strong>{money(p.amount_centavos)}</strong>
            <div
              className={`tally ${tone(data, p.member_id)} mini`}
              role="img"
              aria-label={t("{days} days", { days: p.days })}
            >
              {Array.from({ length: p.days }, (_, i) => (
                <span key={i} className="pending" />
              ))}
            </div>
            <Link to={`/cycles/${cycle.id}`} className="muted">
              {t("round")} {shortDate(cycle.start_date)} →{" "}
              {shortDate(cycle.end_date)}
            </Link>
            {!allowed && <small>{t("not counted")}</small>}
            {allowed && cycle.phase === "settling" && (
              <small>{t("Settling · last day to confirm")}</small>
            )}
            <ProofRefLine value={p.proof_ref} />
          </div>
          <PendingPaymentActions
            id={p.id}
            memberName={name(data, p.member_id)}
            amount={p.amount_centavos}
            allowed={allowed}
            busy={busy}
            run={run}
          />
        </div>
      ),
    });
  }

  for (const p of deleteProposedPayments) {
    const cycle = data.cycles.find((x) => x.id === p.cycle_id);
    if (!cycle) continue;
    confirmItems.push({
      key: `p-del-${p.id}`,
      urgent: true,
      node: (
        <div
          className="sticker confirm urgent"
          key={p.id}
          style={{ flexWrap: "wrap" }}
        >
          <Avatar data={data} id={p.delete_proposed_by!} />
          <div style={{ minWidth: "140px" }}>
            <strong>{money(p.amount_centavos)}</strong>
            <Link to={`/cycles/${cycle.id}`} className="muted">
              {t("round")} {shortDate(cycle.start_date)} →{" "}
              {shortDate(cycle.end_date)}
            </Link>
            <small>{t("Deletion requested")}</small>
          </div>
          <div
            style={{
              display: "flex",
              flex: "0 0 auto",
              gap: "8px",
              alignItems: "center",
              marginLeft: "auto",
              flexWrap: "wrap",
            }}
          >
            <button
              className="secondary"
              aria-label={t("Cancel delete")}
              title={t("Cancel delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_payment", {
                    p_id: p.id,
                    p_action: "decline",
                  }),
                )
              }
            >
              {t("Keep")}
            </button>
            <button
              className="secondary danger"
              aria-label={t("Confirm delete")}
              title={t("Confirm delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_payment", {
                    p_id: p.id,
                    p_action: "accept",
                  }),
                )
              }
            >
              {t("Delete")}
            </button>
          </div>
        </div>
      ),
    });
  }

  for (const r of deleteProposedRepayments) {
    const cycle = data.cycles.find((x) => x.id === r.cycle_id);
    if (!cycle) continue;
    confirmItems.push({
      key: `r-del-${r.id}`,
      urgent: true,
      node: (
        <div
          className="sticker confirm urgent"
          key={r.id}
          style={{ flexWrap: "wrap" }}
        >
          <Avatar data={data} id={r.delete_proposed_by!} />
          <div style={{ minWidth: "140px" }}>
            <strong>{money(r.amount_centavos)}</strong>
            <Link to="/history" className="muted">
              {name(data, r.debtor_id)} → {name(data, r.creditor_id)}
            </Link>
            <small>{t("Deletion requested")}</small>
          </div>
          <div
            style={{
              display: "flex",
              flex: "0 0 auto",
              gap: "8px",
              alignItems: "center",
              marginLeft: "auto",
              flexWrap: "wrap",
            }}
          >
            <button
              className="secondary"
              aria-label={t("Cancel delete")}
              title={t("Cancel delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_repayment", {
                    p_id: r.id,
                    p_action: "decline",
                  }),
                )
              }
            >
              {t("Keep")}
            </button>
            <button
              className="secondary danger"
              aria-label={t("Confirm delete")}
              title={t("Confirm delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_repayment", {
                    p_id: r.id,
                    p_action: "accept",
                  }),
                )
              }
            >
              {t("Delete")}
            </button>
          </div>
        </div>
      ),
    });
  }

  for (const sc of pendingContributions) {
    const goal = (data.savingsGoals ?? []).find((g) => g.id === sc.goal_id);
    const isUrgent = Boolean(goal?.withdraw_proposed_by);
    confirmItems.push({
      key: `sc-${sc.id}`,
      urgent: isUrgent,
      node: (
        <div
          className={`sticker confirm${isUrgent ? " urgent" : ""}`}
          key={sc.id}
        >
          <Avatar data={data} id={sc.member_id} />
          <div>
            <strong>{money(sc.amount_centavos)}</strong>
            {sc.steps ? (
              <div
                className={`tally ${tone(data, sc.member_id)} mini`}
                role="img"
                aria-label={t("{days} days", { days: sc.steps })}
              >
                {Array.from({ length: sc.steps }, (_, i) => (
                  <span key={i} className="pending" />
                ))}
              </div>
            ) : null}
            <Link to={`/ipon/${sc.goal_id}`} className="muted">
              {goal?.title ?? t("Ipon detail")}
            </Link>
            {sc.note && <small>{sc.note}</small>}
          </div>
          <button
            className="round no"
            aria-label={t("Decline {name}'s {amount}", {
              name: name(data, sc.member_id),
              amount: money(sc.amount_centavos),
            })}
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  t("Delete this payment record? The change stays in history."),
                )
              )
                void run(() =>
                  rpc("edit_savings_contribution", {
                    p_id: sc.id,
                    p_delete: true,
                  }),
                );
            }}
          >
            <IconX />
          </button>
          <button
            className="round ok"
            aria-label={t("Confirm {name}'s {amount}", {
              name: name(data, sc.member_id),
              amount: money(sc.amount_centavos),
            })}
            disabled={busy}
            onClick={() =>
              void run(() =>
                rpc("confirm_savings_contribution", { p_id: sc.id }),
              )
            }
          >
            <IconCheck />
          </button>
        </div>
      ),
    });
  }

  for (const sc of deleteProposedContributions) {
    const goal = (data.savingsGoals ?? []).find((g) => g.id === sc.goal_id);
    confirmItems.push({
      key: `sc-del-${sc.id}`,
      urgent: true,
      node: (
        <div
          className="sticker confirm urgent"
          key={sc.id}
          style={{ flexWrap: "wrap" }}
        >
          <Avatar data={data} id={sc.delete_proposed_by!} />
          <div style={{ minWidth: "140px" }}>
            <strong>{money(sc.amount_centavos)}</strong>
            <Link to={`/ipon/${sc.goal_id}`} className="muted">
              {goal?.title ?? t("Ipon detail")}
            </Link>
            <small>{t("Deletion requested")}</small>
          </div>
          <div
            style={{
              display: "flex",
              flex: "0 0 auto",
              gap: "8px",
              alignItems: "center",
              marginLeft: "auto",
              flexWrap: "wrap",
            }}
          >
            <button
              className="secondary"
              aria-label={t("Cancel delete")}
              title={t("Cancel delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_savings_contribution", {
                    p_id: sc.id,
                    p_action: "decline",
                  }),
                )
              }
            >
              {t("Keep")}
            </button>
            <button
              className="secondary danger"
              aria-label={t("Confirm delete")}
              title={t("Confirm delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_savings_contribution", {
                    p_id: sc.id,
                    p_action: "accept",
                  }),
                )
              }
            >
              {t("Delete")}
            </button>
          </div>
        </div>
      ),
    });
  }

  for (const ae of pendingAbono) {
    confirmItems.push({
      key: `ae-${ae.id}`,
      urgent: false,
      node: (
        <div className="sticker confirm" key={ae.id}>
          <Avatar data={data} id={ae.from_member} />
          <div>
            <strong>{money(abonoAmount(ae))}</strong>
            <Link to="/tracker" className="muted">
              {ae.description} ({t("Tracker")})
            </Link>
            {ae.owed_amount_centavos === 0 && (
              <small>{t("Nothing owed")}</small>
            )}
            {ae.note && <small>{ae.note}</small>}
            <ProofRefLine value={ae.proof_ref} />
          </div>
          <button
            className="round no"
            aria-label={t("Decline {name}'s {amount}", {
              name: name(data, ae.from_member),
              amount: money(abonoAmount(ae)),
            })}
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  t("Delete this payment record? The change stays in history."),
                )
              )
                void run(() =>
                  rpc("edit_abono_entry", {
                    p_id: ae.id,
                    p_delete: true,
                  }),
                );
            }}
          >
            <IconX />
          </button>
          <button
            className="round ok"
            aria-label={t("Confirm {name}'s {amount}", {
              name: name(data, ae.from_member),
              amount: money(abonoAmount(ae)),
            })}
            disabled={busy}
            onClick={() =>
              void run(() => rpc("confirm_abono_entry", { p_id: ae.id }))
            }
          >
            <IconCheck />
          </button>
        </div>
      ),
    });
  }

  for (const ae of deleteProposedAbono) {
    confirmItems.push({
      key: `ae-del-${ae.id}`,
      urgent: true,
      node: (
        <div
          className="sticker confirm urgent"
          key={ae.id}
          style={{ flexWrap: "wrap" }}
        >
          <Avatar data={data} id={ae.delete_proposed_by!} />
          <div style={{ minWidth: "140px" }}>
            <strong>{money(abonoAmount(ae))}</strong>
            <Link to="/tracker" className="muted">
              {ae.description} ({t("Tracker")})
            </Link>
            {ae.owed_amount_centavos === 0 && (
              <small>{t("Nothing owed")}</small>
            )}
            <small>{t("Deletion requested")}</small>
            <ProofRefLine value={ae.proof_ref} />
          </div>
          <div
            style={{
              display: "flex",
              flex: "0 0 auto",
              gap: "8px",
              alignItems: "center",
              marginLeft: "auto",
              flexWrap: "wrap",
            }}
          >
            <button
              className="secondary"
              aria-label={t("Cancel delete")}
              title={t("Cancel delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_abono_entry", {
                    p_id: ae.id,
                    p_action: "decline",
                  }),
                )
              }
            >
              {t("Keep")}
            </button>
            <button
              className="secondary danger"
              aria-label={t("Confirm delete")}
              title={t("Confirm delete")}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  rpc("respond_delete_abono_entry", {
                    p_id: ae.id,
                    p_action: "accept",
                  }),
                )
              }
            >
              {t("Delete")}
            </button>
          </div>
        </div>
      ),
    });
  }

  // Urgent/blocked items are never hidden; regular items show up to MAX_INLINE_CONFIRMATIONS before summarizing
  const urgentConfirmItems = confirmItems.filter((item) => item.urgent);
  const regularConfirmItems = confirmItems.filter((item) => !item.urgent);
  const visibleRegularSlots = Math.max(
    1,
    MAX_INLINE_CONFIRMATIONS - urgentConfirmItems.length,
  );
  const inlineRegularItems = regularConfirmItems.slice(0, visibleRegularSlots);
  const overflowRegularItems = regularConfirmItems.slice(visibleRegularSlots);

  // Determine today's action summary
  const myProgress = c
    ? data.progress.find((p) => p.cycle_id === c.id && p.member_id === user)
    : undefined;
  const paidDays = myProgress?.confirmed_days ?? 0;
  const pendingDays = myProgress?.pending_days ?? 0;
  const loggedDays = paidDays + pendingDays;
  const elapsedDays = c
    ? Math.min(
        c.num_days,
        Math.max(
          0,
          Math.round(
            (Date.parse(`${data.today}T00:00:00Z`) -
              Date.parse(`${c.start_date}T00:00:00Z`)) /
              86_400_000,
          ) + 1,
        ),
      )
    : 0;
  // Logging ahead stays an option via /hulog, while due days get the primary button.
  const dueToday = loggedDays < elapsedDays;
  const showPendingPayments =
    c?.status === "accepted" && !closed(c) && pendingDays > 0;

  const hasPrimaryAction = Boolean(
    c &&
    c.status === "accepted" &&
    !closed(c) &&
    loggedDays < c.num_days &&
    dueToday,
  );

  let todaySummary: string | null = null;
  if (c) {
    if (c.status === "proposed") {
      todaySummary =
        c.proposed_by === user
          ? t("Waiting for partner to accept round")
          : t("Respond to the round proposal below");
    } else if (!closed(c)) {
      if (loggedDays >= c.num_days) {
        todaySummary = t("All {total} days logged for this round ✓", {
          total: c.num_days,
        });
      } else if (data.today < c.start_date) {
        todaySummary = t("Round starts {date}", {
          date: shortDate(c.start_date),
        });
      } else if (pendingDays > 0) {
        todaySummary = t("{paid} of {total} days logged · {pending} pending", {
          paid: loggedDays,
          total: c.num_days,
          pending: pendingDays,
        });
      } else {
        if (!dueToday) {
          todaySummary = t(
            "Caught up for today ✓ ({paid} of {total} days done)",
            {
              paid: paidDays,
              total: c.num_days,
            },
          );
        } else {
          todaySummary = t(
            "Log today's {amount} hulog ({paid} of {total} days done)",
            {
              amount: money(c.daily_amount_centavos),
              paid: paidDays,
              total: c.num_days,
            },
          );
        }
      }
    } else {
      const activeWithdrawn = (data.payoutWithdrawals ?? [])
        .filter((entry) => entry.cycle_id === c.id && !entry.voided_at)
        .reduce((sum, entry) => sum + entry.amount_centavos, 0);
      const holder =
        c.holder_id ??
        data.wallets?.find((w) => w.id === c.wallet_id)?.holder_id;
      const done = c.payout_state === "Received";
      const fullLedgerWithdrawal =
        c.pot_centavos > 0 &&
        (c.withdrawn_centavos ?? activeWithdrawn) >= c.pot_centavos;
      const canAcknowledgeFullWithdrawal =
        c.status === "accepted" &&
        done &&
        fullLedgerWithdrawal &&
        !c.received_at &&
        holder != null &&
        holder !== c.receiver_id &&
        c.receiver_id === user;
      const canConfirmPayout =
        (!done && c.receiver_id === user) || canAcknowledgeFullWithdrawal;
      if (canConfirmPayout) {
        todaySummary = t("Confirm payout receipt below");
      } else {
        todaySummary = t("Start a new round when ready");
      }
    }
  }

  return (
    <>
      <h1 className="sr-only">{group.name}</h1>
      <OutboxStrip {...props} />
      {confirmItems.length > 0 && (
        <section className="home-waiting">
          <h2 className="section-label">
            {t("Waiting for your check")} ({confirmItems.length})
          </h2>
          <div className="confirm-list">
            {urgentConfirmItems.map((item) => item.node)}
            {inlineRegularItems.map((item) => item.node)}
            {overflowRegularItems.length > 0 && (
              <details className="confirm-more">
                <summary>
                  {t("Show {count} more waiting", {
                    count: overflowRegularItems.length,
                  })}
                </summary>
                <div className="confirm-list">
                  {overflowRegularItems.map((item) => item.node)}
                </div>
              </details>
            )}
          </div>
        </section>
      )}
      {!c ? (
        <div className="empty">
          <IconSparkles size={48} aria-hidden="true" />
          <p>
            {isSoloMode()
              ? t("Start a round to begin tracking your savings.")
              : t(
                  "Invite your partner from the group tab, then start a round.",
                )}
          </p>
        </div>
      ) : (
        <>
          {todaySummary && (
            <div className="today-action">
              <div className="today-copy">
                <span className="today-label">{t("Today's action")}</span>
                <strong className="today-text">{todaySummary}</strong>
              </div>
              {showPendingPayments && (
                <div className="today-pending">
                  <span>
                    {t("{amount} pending confirmation", {
                      amount: money(pendingDays * c.daily_amount_centavos),
                    })}
                  </span>
                  <Link to={`/cycles/${c.id}`}>
                    {t("View payment records")}
                  </Link>
                </div>
              )}
              {c.status === "accepted" &&
                !closed(c) &&
                loggedDays < c.num_days && (
                  <Link
                    className={dueToday ? "button big" : "button secondary big"}
                    to="/hulog"
                  >
                    <IconPlus aria-hidden="true" />{" "}
                    {dueToday
                      ? t("Hulog {amount}", {
                          amount: money(c.daily_amount_centavos),
                        })
                      : t("Log in advance")}
                  </Link>
                )}
            </div>
          )}
          <div className="round-panel">
            <CycleCard c={c} data={data} user={user} />
            {c.status === "proposed" ? (
              <Proposal c={c} user={user} run={run} busy={busy} />
            ) : (
              <div className="members tally-sheet">
                {data.progress
                  .filter((p) => p.cycle_id === c.id)
                  .map((p) => {
                    const isSolo = isSoloCycle(c);
                    const isSaver = p.member_id === c.receiver_id;
                    const isObserving = isSolo && !isSaver;
                    return (
                      <div className="member" key={p.member_id}>
                        <div className="member-who">
                          <Avatar data={data} id={p.member_id} size="sm" />
                          <strong>{name(data, p.member_id)}</strong>
                          {!isObserving && (
                            <StreakChip data={data} memberId={p.member_id} />
                          )}
                          {!isObserving && (
                            <span className="member-ratio">
                              {p.confirmed_days}/{c.num_days}
                              {p.pending_days > 0
                                ? ` · ${t("Pending {count}", { count: p.pending_days })}`
                                : ""}
                            </span>
                          )}
                        </div>
                        {isObserving ? (
                          <span className="meta">{t("₱0 · Observing")}</span>
                        ) : (
                          <Tally
                            label={name(data, p.member_id)}
                            paid={p.confirmed_days}
                            pending={p.pending_days}
                            total={c.num_days}
                            tone={tone(data, p.member_id)}
                            variant="track"
                          />
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
          <Payout c={c} data={data} user={user} run={run} busy={busy} />
        </>
      )}
      {!live &&
        (!isSoloMode() &&
        data.memberships.filter((m) => m.status === "active").length < 2 ? (
          <>
            <Link className="button big" to="/settings">
              {t("Invite your partner")}
            </Link>
            {c && <p className="meta">{t("A round needs two people.")}</p>}
          </>
        ) : (
          <Link className={`button big${c ? " secondary" : ""}`} to="/propose">
            <IconSparkles aria-hidden="true" /> {t("new round")}
          </Link>
        ))}

      <section className="ipon-home-section">
        <h2 className="section-label">{t("Ipon")}</h2>
        {activeGoals.map((g) => (
          <div key={g.id} className="ipon-home-item">
            <IponCard
              g={g}
              data={data}
              user={user}
              action={
                g.status === "accepted" &&
                !g.withdrawn_at &&
                !g.withdraw_proposed_by ? (
                  <Link
                    className={`button ipon-quick-btn${hasPrimaryAction ? " secondary" : ""}`}
                    to={`/ipon/${g.id}/record`}
                  >
                    <IconPlus size={18} aria-hidden="true" /> {t("Mag-ipon")}
                  </Link>
                ) : undefined
              }
            />
          </div>
        ))}
        <PersonalSavings
          {...props}
          siblingGoals={activeGoals.length > 0}
          showHistory={false}
          secondaryDeposit={hasPrimaryAction}
          trailing={
            activeGoals.length < 3 ? (
              <Link className="button quiet" to="/ipon/new">
                <IconSparkles size={18} aria-hidden="true" />{" "}
                {partner
                  ? t("With {name}", {
                      name: name(data, partner.user_id).trim().split(/\s+/)[0],
                    })
                  : t("With partner")}
              </Link>
            ) : undefined
          }
        />
      </section>
      <Link to="/wishlist" className="recap-link">
        <span>
          {t("Gusto natin")}
          <small className="meta wish-count">
            {wishlist.length > 0
              ? t("{count} still wanted", { count: wantedCount(wishlist) })
              : t("Nothing on the wishlist yet")}
          </small>
        </span>
        <IconChevronRight size={20} aria-hidden="true" />
      </Link>
      <PersonalSavingsHistory data={data} user={user} />
    </>
  );
}
