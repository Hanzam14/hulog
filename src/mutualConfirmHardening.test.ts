import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import Home from "./screens/Home";
import History from "./screens/History";
import type { ViewProps } from "./components/shared";
import { t } from "./i18n";
import { soloRpc } from "./solo";

function makeGroupData(
  overrides?: Partial<ViewProps["data"]>,
): ViewProps["data"] {
  return {
    groups: [
      {
        id: "g1",
        name: "A + B",
        pot_location: "MariBank",
        owner_id: "a",
      },
    ],
    memberships: [
      {
        group_id: "g1",
        user_id: "a",
        status: "active",
        last_seen_history_at: "2026-11-01T00:00:00Z",
      },
      {
        group_id: "g1",
        user_id: "b",
        status: "active",
        last_seen_history_at: "2026-11-01T00:00:00Z",
      },
    ],
    profiles: [
      {
        id: "a",
        display_name: "Ana",
        email: "a@test",
        avatar_url: null,
        nickname: "Ana",
        avatar_kind: "initial",
        avatar_emoji: null,
        color: "pink",
      },
      {
        id: "b",
        display_name: "Ben",
        email: "b@test",
        avatar_url: null,
        nickname: "Ben",
        avatar_kind: "initial",
        avatar_emoji: null,
        color: "blue",
      },
    ],
    invites: [],
    cycles: [
      {
        id: "c1",
        group_id: "g1",
        daily_amount_centavos: 10000,
        num_days: 5,
        start_date: "2026-11-01",
        end_date: "2026-11-05",
        receiver_id: "a",
        proposed_by: "a",
        status: "accepted",
        received_at: null,
        created_at: "2026-11-01T00:00:00Z",
        pot_centavos: 100000,
        target_centavos: 100000,
        days_left: 5,
        phase: "open",
        payout_state: "Pending",
      },
    ],
    payments: [],
    repayments: [],
    progress: [],
    payoutWithdrawals: [],
    changes: [],
    today: "2026-11-01",
    ...overrides,
  };
}

describe("mutual confirmation hardening UI", () => {
  it("shows edited payment to the other member on Home even if they are the payer", () => {
    const data = makeGroupData({
      payments: [
        {
          id: "p1",
          cycle_id: "c1",
          member_id: "a",
          days: 2,
          amount_centavos: 20000,
          last_edited_by: "b",
          delete_proposed_by: null,
          status: "pending",
          was_confirmed: true,
          created_at: "2026-11-01T00:00:00Z",
          deleted_at: null,
        },
      ],
    });
    const htmlForA = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(Home, {
          data,
          user: "a",
          busy: false,
          run: vi.fn(),
        }),
      ),
    );
    const htmlForB = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(Home, {
          data,
          user: "b",
          busy: false,
          run: vi.fn(),
        }),
      ),
    );
    expect(htmlForA).toContain("₱200.00");
    expect(htmlForA).toContain("round ok");
    expect(htmlForB).not.toContain("round ok");
  });

  it("shows two-step delete proposal on Home for payments and repayments", () => {
    const data = makeGroupData({
      payments: [
        {
          id: "p1",
          cycle_id: "c1",
          member_id: "a",
          days: 2,
          amount_centavos: 20000,
          last_edited_by: null,
          delete_proposed_by: "b",
          status: "confirmed",
          was_confirmed: true,
          created_at: "2026-11-01T00:00:00Z",
          deleted_at: null,
        },
      ],
      repayments: [
        {
          id: "r1",
          cycle_id: "c1",
          debtor_id: "b",
          creditor_id: "a",
          amount_centavos: 15000,
          last_edited_by: null,
          delete_proposed_by: "b",
          status: "confirmed",
          was_confirmed: true,
          deleted_at: null,
        },
      ],
    });
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(Home, {
          data,
          user: "a",
          busy: false,
          run: vi.fn(),
        }),
      ),
    );
    expect(html).toContain(t("Deletion requested"));
    expect(html).toContain("₱200.00");
    expect(html).toContain("₱150.00");
  });

  it("allows debtor to confirm creditor-edited repayment in History", () => {
    const data = makeGroupData({
      cycles: [
        {
          id: "c1",
          group_id: "g1",
          daily_amount_centavos: 10000,
          num_days: 5,
          start_date: "2026-10-01",
          end_date: "2026-10-05",
          receiver_id: "a",
          proposed_by: "a",
          status: "accepted",
          received_at: null,
          created_at: "2026-10-01T00:00:00Z",
          pot_centavos: 100000,
          target_centavos: 100000,
          days_left: 0,
          phase: "ended",
          payout_state: "Pending",
        },
      ],
      repayments: [
        {
          id: "r1",
          cycle_id: "c1",
          debtor_id: "b",
          creditor_id: "a",
          amount_centavos: 10000,
          last_edited_by: "a",
          delete_proposed_by: null,
          status: "pending",
          was_confirmed: true,
          deleted_at: null,
        },
      ],
    });
    const htmlForB = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(History, {
          data,
          user: "b",
          busy: false,
          run: vi.fn(),
        }),
      ),
    );
    const htmlForA = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(History, {
          data,
          user: "a",
          busy: false,
          run: vi.fn(),
        }),
      ),
    );
    expect(htmlForB).toContain(t("Confirm repayment"));
    expect(htmlForA).not.toContain(t("Confirm repayment"));
  });

  it("handles respond_delete_payment and respond_delete_repayment in soloRpc", async () => {
    expect(
      await soloRpc("respond_delete_repayment", {
        p_id: "r1",
        p_action: "accept",
      }),
    ).toBe(true);
    expect(
      await soloRpc("respond_delete_payment", {
        p_id: "missing",
        p_action: "decline",
      }),
    ).toBe(true);
  });
});
