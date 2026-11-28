import { t, label } from "../i18n";
import PendingPaymentActions from "../components/PendingPaymentActions";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ViewProps } from "../components/shared";
import { name } from "../components/shared";
import { rpc } from "../data";
import type { Payment } from "../data";
import { ProofRefField, ProofRefLine } from "../components/ProofRef";
import { cleanProofRef, editPaymentArgs } from "../proofRef";
import { money, shortDate } from "../helpers";
import CycleCard from "../components/CycleCard";
import Proposal from "../components/Proposal";
import Payout from "../components/Payout";
import GivePayout from "../components/GivePayout";
import CloseEarly from "../components/CloseEarly";
import RoundCalendar from "../components/RoundCalendar";

export default function Detail({ data, user, run, busy }: ViewProps) {
  const { id } = useParams();
  const c = data.cycles.find((cycle) => cycle.id === id);
  const [editing, setEditing] = useState<string | null>(null);
  const [editDaysText, setEditDaysText] = useState("1");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Only the creator can change the reference, and only while it is pending.
  const canEditRef = (p: Payment) =>
    p.created_by === user && p.status === "pending";
  if (!c)
    return (
      <p>
        {t("Cycle unavailable.")} <Link to="/">{t("Go home")}</Link>
      </p>
    );

  const allActiveWallets = (data.wallets ?? []).filter((w) => !w.archived_at);
  const canMoveWallet =
    c.status === "accepted" &&
    c.payout_state !== "Received" &&
    allActiveWallets.length > 1;
  const isAfterEndDate = c.phase === "settling" || c.phase === "ended";
  const candidateWallets = allActiveWallets.filter((w) => {
    if (w.id === c.wallet_id) return false;
    if (isAfterEndDate) {
      return user === c.holder_id && w.holder_id === c.holder_id;
    }
    return true;
  });
  const pendingWallet = (data.wallets ?? []).find(
    (w) => w.id === c.pending_wallet_id,
  );

  return (
    <>
      <h1>{t("Cycle detail")}</h1>
      <section>
        <CycleCard c={c} data={data} user={user} />
        <GivePayout c={c} data={data} user={user} run={run} busy={busy} />
        <CloseEarly c={c} data={data} user={user} run={run} busy={busy} />
        {c.status === "proposed" && (
          <Proposal c={c} user={user} run={run} busy={busy} />
        )}
      </section>
      <RoundCalendar c={c} data={data} user={user} />
      {canMoveWallet && (
        <details className="cycle-wallet-control">
          <summary>{t("Move pot to another wallet")}</summary>
          {c.pending_wallet_id ? (
            <div className="notice" role="alert">
              <p style={{ margin: "0 0 8px" }}>
                {t("Wallet change proposed: {wallet}", {
                  wallet: pendingWallet?.label ?? "",
                })}
              </p>
              <div className="actions" style={{ margin: 0 }}>
                {c.wallet_proposed_by === user ? (
                  <button
                    type="button"
                    className="quiet danger"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        rpc("respond_cycle_wallet", {
                          p_cycle_id: c.id,
                          p_action: "cancel",
                        }),
                      )
                    }
                  >
                    {t("Cancel wallet move")}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          rpc("respond_cycle_wallet", {
                            p_cycle_id: c.id,
                            p_action: "accept",
                          }),
                        )
                      }
                    >
                      {t("Accept wallet move")}
                    </button>
                    <button
                      type="button"
                      className="quiet danger"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          rpc("respond_cycle_wallet", {
                            p_cycle_id: c.id,
                            p_action: "decline",
                          }),
                        )
                      }
                    >
                      {t("Decline wallet move")}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            candidateWallets.length > 0 && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const fd = new FormData(e.currentTarget);
                  const nextWallet = String(fd.get("wallet_id"));
                  if (nextWallet && nextWallet !== c.wallet_id) {
                    void run(() =>
                      rpc("propose_cycle_wallet", {
                        p_cycle_id: c.id,
                        p_wallet_id: nextWallet,
                      }),
                    );
                  }
                }}
                style={{ display: "grid", gap: "8px" }}
              >
                <select
                  aria-label={t("Move pot to another wallet")}
                  name="wallet_id"
                  defaultValue={candidateWallets[0]?.id}
                  disabled={busy}
                >
                  {candidateWallets.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.label} ({name(data, w.holder_id)})
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="secondary"
                  disabled={busy}
                  style={{ justifySelf: "start" }}
                >
                  {t("Move pot to another wallet")}
                </button>
              </form>
            )
          )}
        </details>
      )}
      <section>
        <h2>{t("Payments")}</h2>
        {data.payments
          .filter((p) => p.cycle_id === id)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))
          .map((p) => (
            <article className="entry pay-row" key={p.id}>
              <div className="row">
                <span>
                  <b>{name(data, p.member_id)}</b> · {p.days}{" "}
                  {t(p.days === 1 ? "day" : "days")}
                </span>
                <b>{money(p.amount_centavos)}</b>
              </div>
              <p>
                {shortDate(
                  new Date(p.created_at).toLocaleDateString("en-CA", {
                    timeZone: "Asia/Manila",
                  }),
                )}
                {p.status !== "confirmed" || p.deleted_at ? (
                  <>
                    {" · "}
                    <span className="chip">
                      {p.deleted_at
                        ? t("Deleted")
                        : p.delete_proposed_by
                          ? t("Deletion requested")
                          : p.status === "pending" &&
                              c.phase === "ended" &&
                              !p.was_confirmed
                            ? t("Unconfirmed — not counted")
                            : label(p.status)}
                    </span>
                  </>
                ) : null}
                {p.note && <i> · {p.note}</i>}
              </p>
              <ProofRefLine value={p.proof_ref} />
              {!p.deleted_at && (
                <>
                  <div className="actions">
                    <button
                      className="quiet"
                      disabled={busy}
                      onClick={() => {
                        if (editing === p.id) {
                          setEditing(null);
                        } else {
                          setEditing(p.id);
                          setEditDaysText(String(p.days));
                          setDetailsOpen(Boolean(p.note || p.proof_ref));
                          setFormError(null);
                        }
                      }}
                    >
                      {t("Edit days")}
                    </button>
                    {!p.delete_proposed_by && (
                      <button
                        className="quiet danger"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              t(
                                "Delete this payment record? The change stays in history.",
                              ),
                            )
                          )
                            void run(() =>
                              rpc("edit_payment", {
                                p_id: p.id,
                                p_delete: true,
                              }),
                            );
                        }}
                      >
                        {t("Delete")}
                      </button>
                    )}
                    {(p.last_edited_by ?? p.member_id) !== user &&
                      p.status === "pending" &&
                      !p.delete_proposed_by && (
                        <PendingPaymentActions
                          id={p.id}
                          memberName={name(data, p.member_id)}
                          amount={p.amount_centavos}
                          allowed={c.phase !== "ended" || p.was_confirmed}
                          busy={busy}
                          run={run}
                        />
                      )}
                    {p.delete_proposed_by && p.delete_proposed_by !== user && (
                      <>
                        <button
                          className="secondary"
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
                      </>
                    )}
                    {p.delete_proposed_by === user && (
                      <button
                        className="quiet"
                        disabled={busy}
                        onClick={() =>
                          void run(() =>
                            rpc("respond_delete_payment", {
                              p_id: p.id,
                              p_action: "cancel",
                            }),
                          )
                        }
                      >
                        {t("Cancel delete")}
                      </button>
                    )}
                  </div>
                  {editing === p.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const f = new FormData(e.currentTarget);
                        const newDays = Number(f.get("days"));
                        const noteVal = f.get("note")
                          ? String(f.get("note")).trim()
                          : "";
                        if (noteVal.length > 140) {
                          setDetailsOpen(true);
                          setFormError(
                            t("Note must be at most 140 characters"),
                          );
                          return;
                        }
                        let ref: string | null | undefined;
                        try {
                          ref = canEditRef(p)
                            ? cleanProofRef(f.get("proof_ref"))
                            : undefined;
                        } catch (err) {
                          const msg =
                            err instanceof Error ? err.message : String(err);
                          setDetailsOpen(true);
                          setFormError(label(msg));
                          return;
                        }
                        setFormError(null);
                        void run(async () => {
                          const payload: Record<string, unknown> = {
                            p_id: p.id,
                            p_days: newDays,
                            p_note: noteVal,
                          };
                          await rpc(
                            "edit_payment",
                            editPaymentArgs(payload, ref),
                          );
                          setEditing(null);
                        });
                      }}
                    >
                      <label>
                        {t("Correct number of days")}
                        <input
                          name="days"
                          type="number"
                          min="1"
                          max={c.num_days}
                          value={editDaysText}
                          onChange={(e) => setEditDaysText(e.target.value)}
                          required
                        />
                      </label>
                      {Number(editDaysText) >= 1 && (
                        <strong className="amount-preview">
                          {money(
                            Number(editDaysText) * c.daily_amount_centavos,
                          )}
                        </strong>
                      )}
                      <details
                        className="form-optional"
                        open={detailsOpen}
                        onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
                      >
                        <summary>{t("Note & payment ref (optional)")}</summary>
                        <div className="form-optional-body">
                          <label>
                            {t("Note (optional)")}
                            <input
                              name="note"
                              type="text"
                              maxLength={140}
                              defaultValue={p.note ?? ""}
                              onChange={() => {
                                if (formError) setFormError(null);
                              }}
                            />
                          </label>
                          {canEditRef(p) && (
                            <ProofRefField
                              name="proof_ref"
                              defaultValue={p.proof_ref ?? ""}
                            />
                          )}
                        </div>
                      </details>
                      {formError && (
                        <p className="field-error" role="alert">
                          {formError}
                        </p>
                      )}
                      <button disabled={busy}>{t("Save correction")}</button>
                    </form>
                  )}
                </>
              )}
            </article>
          ))}
      </section>
      <Payout c={c} data={data} user={user} run={run} busy={busy} />
    </>
  );
}
