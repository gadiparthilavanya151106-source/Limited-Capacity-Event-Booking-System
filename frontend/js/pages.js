import { api, ApiError } from "./api.js";
import { authState, isAuthenticated, isOrganiser, setSession } from "./auth.js";
import {
  clearCountdownTimers,
  escapeHtml,
  formatCountdown,
  formatDateTime,
  getAvailabilityBadge,
  mountCountdownTimers,
  renderEventCard,
  renderInventoryBar,
  showToast,
} from "./components.js";

function navigate(hash) {
  window.location.hash = hash;
}

function getIdempotencyKeyForHold(holdId) {
  const storageKey = `seatguard_idem_${holdId}`;
  let existing = sessionStorage.getItem(storageKey);
  if (!existing) {
    existing = (crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    sessionStorage.setItem(storageKey, existing);
  }
  return existing;
}

export async function renderLandingPage(root) {
  clearCountdownTimers();
  root.innerHTML = `
    <div class="container">
      <section class="hero">
        <div class="hero-eyebrow">PostgreSQL Row-Locked Inventory &bull; Zero Overselling</div>
        <h1>Limited-Capacity Event Booking Built for Concurrency.</h1>
        <p>
          Reserve seats with atomic 2-minute holds, live countdown timers, idempotent booking
          confirmations, and strict backend ownership verification.
        </p>
        <div class="hero-actions">
          <a href="#/events" class="btn btn-lg btn-hero-light">Browse Live Events</a>
          ${
            isAuthenticated()
              ? isOrganiser()
                ? `<a href="#/organiser" class="btn btn-lg btn-hero-outline">Organiser Dashboard</a>`
                : `<a href="#/my-bookings" class="btn btn-lg btn-hero-outline">View My Bookings</a>`
              : `<a href="#/register" class="btn btn-lg btn-hero-outline">Create Free Account</a>`
          }
        </div>
      </section>

      <div class="grid-guarantees">
        <div class="guarantee-card">
          <div class="guarantee-tag">G1 &bull; ROW LOCKING</div>
          <h3>Zero Overselling</h3>
          <p>PostgreSQL <code>SELECT ... FOR UPDATE</code> serializes concurrent seat reservations at capacity.</p>
        </div>
        <div class="guarantee-card">
          <div class="guarantee-tag">G2 &bull; AUTO EXPIRY</div>
          <h3>2-Minute Holds</h3>
          <p>Unconfirmed holds expire via background sweeper and lazy transaction-time cleanup.</p>
        </div>
        <div class="guarantee-card">
          <div class="guarantee-tag">G3 &bull; IDEMPOTENCY</div>
          <h3>Safe Retries</h3>
          <p>Unique DB-enforced idempotency keys guarantee repeated confirm calls return the same booking.</p>
        </div>
        <div class="guarantee-card">
          <div class="guarantee-tag">G4 &bull; OWNERSHIP</div>
          <h3>Backend AuthZ</h3>
          <p>Every hold, confirm, and cancel operation verifies JWT identity and resource ownership.</p>
        </div>
        <div class="guarantee-card">
          <div class="guarantee-tag">G5 &bull; RECONCILED</div>
          <h3>Exact Inventory</h3>
          <p>Available seats always equal Capacity minus Active Holds and Confirmed Bookings.</p>
        </div>
      </div>

      <div class="section-head">
        <div>
          <h2>Upcoming Events</h2>
          <p class="section-subtitle">Real-time seat availability synced directly from PostgreSQL.</p>
        </div>
        <a href="#/events" class="btn btn-secondary">View All Events &rarr;</a>
      </div>
      <div id="landing-events" class="grid-3">
        <div class="card">Loading upcoming events...</div>
      </div>
    </div>
  `;

  try {
    const events = await api.listEvents();
    const container = document.getElementById("landing-events");
    if (!container) return;
    if (!events.length) {
      container.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <h3>No events published yet</h3>
          <p>Register as an organiser to create the first limited-capacity event.</p>
          <a href="#/register" class="btn btn-primary" style="margin-top: 8px;">Get Started</a>
        </div>
      `;
      return;
    }
    container.innerHTML = events.slice(0, 3).map(renderEventCard).join("");
  } catch (err) {
    const container = document.getElementById("landing-events");
    if (container) {
      container.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  }
}

export async function renderLoginPage(root, onAuthChange) {
  clearCountdownTimers();
  root.innerHTML = `
    <div class="container">
      <div class="card auth-wrap">
        <h2 style="margin-top: 0;">Sign In to SeatGuard</h2>
        <p class="section-subtitle" style="margin-bottom: 18px;">
          Access your seat holds, confirmed tickets, or organiser console.
        </p>
        <div id="login-error" class="alert alert-error hidden"></div>
        <form id="login-form">
          <div class="form-group">
            <label class="form-label" for="login-email">Email Address</label>
            <input class="form-control" id="login-email" type="email" required placeholder="you@example.com" />
          </div>
          <div class="form-group">
            <label class="form-label" for="login-password">Password</label>
            <input class="form-control" id="login-password" type="password" required placeholder="Enter your password" />
          </div>
          <button type="submit" class="btn btn-primary btn-lg" style="width: 100%;" id="login-submit">
            Sign In
          </button>
        </form>
        <p style="margin: 18px 0 0; text-align: center; font-size: 0.9rem; color: var(--text-secondary);">
          Don't have an account? <a href="#/register" style="color: var(--primary); font-weight: 600;">Register here</a>
        </p>
      </div>
    </div>
  `;

  document.getElementById("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = document.getElementById("login-error");
    const submitBtn = document.getElementById("login-submit");
    errBox.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Signing in...";

    try {
      const email = document.getElementById("login-email").value.trim();
      const password = document.getElementById("login-password").value;
      const data = await api.login({ email, password });
      setSession(data);
      onAuthChange();
      showToast(`Welcome back, ${data.user.name}!`, "success");
      const redirect = sessionStorage.getItem("seatguard_redirect");
      sessionStorage.removeItem("seatguard_redirect");
      navigate(redirect || (data.user.role === "organiser" ? "#/organiser" : "#/events"));
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Sign In";
    }
  });
}

export async function renderRegisterPage(root, onAuthChange) {
  clearCountdownTimers();
  let selectedRole = "user";

  root.innerHTML = `
    <div class="container">
      <div class="card auth-wrap">
        <h2 style="margin-top: 0;">Create Your Account</h2>
        <p class="section-subtitle" style="margin-bottom: 18px;">
          Choose Attendee to book seats or Organiser to publish and manage events.
        </p>
        <div id="register-error" class="alert alert-error hidden"></div>
        <form id="register-form">
          <div class="form-group">
            <label class="form-label">Account Role</label>
            <div class="role-selector">
              <button type="button" class="role-option selected" data-role="user">
                <strong>Attendee</strong>
                <span>Browse events &amp; book seats</span>
              </button>
              <button type="button" class="role-option" data-role="organiser">
                <strong>Organiser</strong>
                <span>Create &amp; monitor events</span>
              </button>
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="reg-name">Full Name</label>
            <input class="form-control" id="reg-name" type="text" required minlength="2" placeholder="Lavanya Sharma" />
          </div>
          <div class="form-group">
            <label class="form-label" for="reg-email">Email Address</label>
            <input class="form-control" id="reg-email" type="email" required placeholder="lavanya@example.com" />
          </div>
          <div class="form-group">
            <label class="form-label" for="reg-password">Password (min 8 chars)</label>
            <input class="form-control" id="reg-password" type="password" required minlength="8" maxlength="72" placeholder="At least 8 characters" />
          </div>
          <button type="submit" class="btn btn-primary btn-lg" style="width: 100%;" id="reg-submit">
            Create Account
          </button>
        </form>
        <p style="margin: 18px 0 0; text-align: center; font-size: 0.9rem; color: var(--text-secondary);">
          Already registered? <a href="#/login" style="color: var(--primary); font-weight: 600;">Sign in</a>
        </p>
      </div>
    </div>
  `;

  document.querySelectorAll(".role-option").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectedRole = btn.getAttribute("data-role");
      document.querySelectorAll(".role-option").forEach((b) => b.classList.remove("selected"));
      btn.classList.add("selected");
    });
  });

  document.getElementById("register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = document.getElementById("register-error");
    const submitBtn = document.getElementById("reg-submit");
    errBox.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Creating account...";

    try {
      const payload = {
        name: document.getElementById("reg-name").value.trim(),
        email: document.getElementById("reg-email").value.trim(),
        password: document.getElementById("reg-password").value,
        role: selectedRole,
      };
      const data = await api.register(payload);
      setSession(data);
      onAuthChange();
      showToast("Account created successfully!", "success");
      navigate(data.user.role === "organiser" ? "#/organiser" : "#/events");
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Create Account";
    }
  });
}

export async function renderEventsPage(root) {
  clearCountdownTimers();
  root.innerHTML = `
    <div class="container">
      <div class="section-head" style="margin-top: 0;">
        <div>
          <h2>Events Dashboard</h2>
          <p class="section-subtitle">Browse all events with live capacity, holds, and confirmed bookings.</p>
        </div>
        ${
          isOrganiser()
            ? `<a href="#/organiser" class="btn btn-primary">+ Create Event</a>`
            : ""
        }
      </div>

      <div class="toolbar">
        <input type="search" id="events-search" class="form-control search-input" placeholder="Search by event name, venue, or organiser..." />
        <div style="display: flex; gap: 8px; flex-wrap: wrap;">
          <select id="events-filter" class="form-control" style="width: auto;">
            <option value="all">All Availability</option>
            <option value="available">Available Only</option>
            <option value="sold_out">Sold Out</option>
          </select>
          <button id="events-refresh" class="btn btn-secondary">Refresh Inventory</button>
        </div>
      </div>

      <div id="events-grid" class="grid-3">
        <div class="card">Loading events...</div>
      </div>
    </div>
  `;

  let allEvents = [];

  const draw = () => {
    const query = (document.getElementById("events-search")?.value || "").toLowerCase().trim();
    const filter = document.getElementById("events-filter")?.value || "all";
    const grid = document.getElementById("events-grid");
    if (!grid) return;

    const filtered = allEvents.filter((ev) => {
      const matchesText =
        !query ||
        ev.name.toLowerCase().includes(query) ||
        ev.venue.toLowerCase().includes(query) ||
        ev.organiser_name.toLowerCase().includes(query);
      const matchesFilter =
        filter === "all" ||
        (filter === "available" && ev.available_seats > 0) ||
        (filter === "sold_out" && ev.available_seats <= 0);
      return matchesText && matchesFilter;
    });

    if (!filtered.length) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <h3>No matching events found</h3>
          <p>Try clearing your search filter or check back soon for new events.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered.map(renderEventCard).join("");
  };

  const load = async () => {
    try {
      allEvents = await api.listEvents();
      draw();
    } catch (err) {
      const grid = document.getElementById("events-grid");
      if (grid) grid.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  };

  document.getElementById("events-search").addEventListener("input", draw);
  document.getElementById("events-filter").addEventListener("change", draw);
  document.getElementById("events-refresh").addEventListener("click", () => {
    load();
    showToast("Inventory refreshed from PostgreSQL.");
  });

  await load();
}

export async function renderEventDetailsPage(root, eventId) {
  clearCountdownTimers();
  root.innerHTML = `<div class="container"><div class="card">Loading event details...</div></div>`;

  const loadPage = async () => {
    try {
      const [event, myData] = await Promise.all([
        api.getEvent(eventId),
        isAuthenticated() ? api.myBookings().catch(() => null) : Promise.resolve(null),
      ]);

      const activeHoldsForEvent = (myData?.active_holds || []).filter(
        (h) => h.event_id === event.id && h.remaining_seconds > 0
      );

      let seatCount = 1;
      const maxSelectable = Math.max(1, event.available_seats);

      root.innerHTML = `
        <div class="container">
          <div style="margin-bottom: 16px;">
            <a href="#/events" class="btn btn-secondary btn-sm">&larr; Back to Events</a>
          </div>

          <div class="details-layout">
            <div class="card">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
                <span class="badge badge-neutral">${escapeHtml(event.venue)}</span>
                ${getAvailabilityBadge(event)}
              </div>
              <h1 style="margin: 14px 0 10px; font-size: 1.85rem; letter-spacing: -0.02em;">
                ${escapeHtml(event.name)}
              </h1>
              <div class="event-meta" style="margin-bottom: 18px;">
                <span><strong>Date &amp; Time:</strong> ${escapeHtml(formatDateTime(event.event_date))}</span>
                <span><strong>Organiser:</strong> ${escapeHtml(event.organiser_name)}</span>
              </div>
              <p style="color: var(--text-secondary); white-space: pre-line; margin-bottom: 24px;">
                ${escapeHtml(event.description)}
              </p>

              <h3 style="margin: 0 0 8px; font-size: 1rem;">Live Seat Inventory</h3>
              ${renderInventoryBar(event)}
              <div class="kpi-grid">
                <div class="kpi-box">
                  <div class="kpi-val">${event.total_capacity}</div>
                  <div class="kpi-lbl">Fixed Capacity</div>
                </div>
                <div class="kpi-box">
                  <div class="kpi-val" style="color: var(--success)">${event.available_seats}</div>
                  <div class="kpi-lbl">Available to Hold</div>
                </div>
                <div class="kpi-box">
                  <div class="kpi-val" style="color: var(--warning)">${event.active_holds_seats}</div>
                  <div class="kpi-lbl">Active Holds (${event.active_holds_count})</div>
                </div>
                <div class="kpi-box">
                  <div class="kpi-val" style="color: var(--primary)">${event.confirmed_seats}</div>
                  <div class="kpi-lbl">Confirmed (${event.confirmed_bookings_count} bookings)</div>
                </div>
              </div>
              <div style="font-size: 0.82rem; color: var(--text-muted);">
                Inventory Reconciliation Status:
                <strong style="color: ${event.reconciled ? "var(--success)" : "var(--danger)"}">
                  ${event.reconciled ? "Verified (Capacity = Available + Holds + Confirmed)" : "Mismatch Detected"}
                </strong>
              </div>
            </div>

            <div>
              ${
                activeHoldsForEvent.length
                  ? activeHoldsForEvent
                      .map(
                        (hold) => `
                  <div class="hold-banner">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
                      <div>
                        <span class="badge badge-warning">Your Active Hold</span>
                        <div style="font-weight: 700; margin-top: 6px;">${hold.seat_count} seat(s) reserved</div>
                      </div>
                      <div class="countdown-clock" data-countdown-expires="${hold.expires_at}">
                        ${formatCountdown(hold.remaining_seconds)}
                      </div>
                    </div>
                    <p style="font-size: 0.84rem; color: var(--text-secondary); margin: 8px 0 12px;">
                      Confirm before the 2-minute timer expires or seats automatically return to inventory.
                    </p>
                    <div style="display: flex; gap: 8px; flex-wrap: wrap;">
                      <a href="#/confirm/${hold.id}" class="btn btn-success" style="flex: 1;">
                        Proceed to Confirm
                      </a>
                      <button class="btn btn-ghost-danger cancel-hold-btn" data-hold-id="${hold.id}">
                        Cancel Hold
                      </button>
                    </div>
                  </div>
                `
                      )
                      .join("")
                  : ""
              }

              <div class="card">
                <h2 style="margin-top: 0; font-size: 1.25rem;">Hold Seats (2-Minute Lock)</h2>
                <p class="section-subtitle" style="margin-bottom: 18px;">
                  Temporarily lock seats while you complete confirmation. Unconfirmed holds release automatically.
                </p>

                <div id="hold-error" class="alert alert-error hidden"></div>

                ${
                  event.available_seats <= 0
                    ? `<div class="alert alert-info">All seats are currently held or confirmed. Check back shortly in case a hold expires or a booking is cancelled.</div>`
                    : !isAuthenticated()
                    ? `
                      <div class="alert alert-info">Sign in to hold seats for this event.</div>
                      <button id="signin-to-book" class="btn btn-primary btn-lg" style="width: 100%;">
                        Sign In to Reserve Seats
                      </button>
                    `
                    : `
                      <div class="form-group">
                        <label class="form-label">Number of Seats (1 to ${maxSelectable})</label>
                        <div class="seat-stepper">
                          <button type="button" class="stepper-btn" id="seat-minus">-</button>
                          <input
                            type="number"
                            id="seat-count-input"
                            class="form-control"
                            style="width: 90px; text-align: center; font-weight: 700;"
                            min="1"
                            max="${maxSelectable}"
                            value="1"
                          />
                          <button type="button" class="stepper-btn" id="seat-plus">+</button>
                        </div>
                      </div>
                      <button id="create-hold-btn" class="btn btn-primary btn-lg" style="width: 100%;">
                        Hold 1 Seat for 2:00
                      </button>
                    `
                }
              </div>
            </div>
          </div>
        </div>
      `;

      mountCountdownTimers(() => {
        showToast("A seat hold expired — refreshing inventory.", "info");
        loadPage();
      });

      const signinBtn = document.getElementById("signin-to-book");
      if (signinBtn) {
        signinBtn.addEventListener("click", () => {
          sessionStorage.setItem("seatguard_redirect", `#/events/${event.id}`);
          navigate("#/login");
        });
      }

      const seatInput = document.getElementById("seat-count-input");
      const holdBtn = document.getElementById("create-hold-btn");
      if (seatInput && holdBtn) {
        const updateSeatLabel = () => {
          let val = parseInt(seatInput.value, 10);
          if (Number.isNaN(val) || val < 1) val = 1;
          if (val > maxSelectable) val = maxSelectable;
          seatCount = val;
          seatInput.value = String(val);
          holdBtn.textContent = `Hold ${val} ${val === 1 ? "Seat" : "Seats"} for 2:00`;
        };

        document.getElementById("seat-minus").addEventListener("click", () => {
          seatInput.value = String(Math.max(1, seatCount - 1));
          updateSeatLabel();
        });
        document.getElementById("seat-plus").addEventListener("click", () => {
          seatInput.value = String(Math.min(maxSelectable, seatCount + 1));
          updateSeatLabel();
        });
        seatInput.addEventListener("input", updateSeatLabel);

        holdBtn.addEventListener("click", async () => {
          const errBox = document.getElementById("hold-error");
          errBox.classList.add("hidden");
          holdBtn.disabled = true;
          holdBtn.textContent = "Locking seats...";

          try {
            const hold = await api.createHold({
              event_id: event.id,
              seat_count: seatCount,
            });
            showToast(`Held ${hold.seat_count} seat(s) for 2 minutes!`, "success");
            navigate(`#/confirm/${hold.id}`);
          } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove("hidden");
            holdBtn.disabled = false;
            updateSeatLabel();
            if (err instanceof ApiError && err.status === 409) {
              setTimeout(loadPage, 1200);
            }
          }
        });
      }

      document.querySelectorAll(".cancel-hold-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const holdId = btn.getAttribute("data-hold-id");
          btn.disabled = true;
          try {
            await api.cancelHold(holdId);
            showToast("Hold cancelled and seats released.", "success");
            loadPage();
          } catch (err) {
            showToast(err.message, "error");
            loadPage();
          }
        });
      });
    } catch (err) {
      root.innerHTML = `
        <div class="container">
          <div class="alert alert-error">${escapeHtml(err.message)}</div>
          <a href="#/events" class="btn btn-secondary">Back to Events</a>
        </div>
      `;
    }
  };

  await loadPage();
}

export async function renderConfirmPage(root, holdId) {
  clearCountdownTimers();
  if (!isAuthenticated()) {
    sessionStorage.setItem("seatguard_redirect", `#/confirm/${holdId}`);
    navigate("#/login");
    return;
  }

  root.innerHTML = `<div class="container"><div class="card">Loading hold details...</div></div>`;

  const idempotencyKey = getIdempotencyKeyForHold(holdId);

  const renderConfirmationReceipt = (booking) => {
    clearCountdownTimers();
    root.innerHTML = `
      <div class="container">
        <div class="card auth-wrap" style="max-width: 580px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
            <span class="badge badge-success">BOOKING CONFIRMED</span>
            ${
              booking.idempotent_replay
                ? `<span class="badge badge-primary">Idempotent Replay (No Duplicate)</span>`
                : ""
            }
          </div>
          <h2 style="margin: 14px 0 6px;">Your Seats Are Confirmed</h2>
          <p class="section-subtitle" style="margin-bottom: 18px;">
            Save your unique booking code below for check-in or management.
          </p>

          <div class="kpi-grid">
            <div class="kpi-box">
              <div class="kpi-lbl">Unique Booking ID</div>
              <div style="margin-top: 6px;"><span class="mono-code">${escapeHtml(booking.booking_code)}</span></div>
            </div>
            <div class="kpi-box">
              <div class="kpi-lbl">Seats Confirmed</div>
              <div class="kpi-val" style="margin-top: 4px;">${booking.seat_count}</div>
            </div>
          </div>

          <div style="background: var(--surface-muted); border-radius: var(--radius-sm); padding: 14px; margin-bottom: 18px; font-size: 0.9rem;">
            <div><strong>Event:</strong> ${escapeHtml(booking.event_name)}</div>
            <div><strong>Venue:</strong> ${escapeHtml(booking.venue)}</div>
            <div><strong>Date:</strong> ${escapeHtml(formatDateTime(booking.event_date))}</div>
            <div style="margin-top: 6px;"><strong>Idempotency Key:</strong> <span class="mono-code">${escapeHtml(idempotencyKey)}</span></div>
          </div>

          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <a href="#/my-bookings" class="btn btn-primary" style="flex: 1;">Go to My Bookings</a>
            <button id="replay-confirm-btn" class="btn btn-secondary">
              Test Idempotent Retry
            </button>
          </div>
        </div>
      </div>
    `;

    document.getElementById("replay-confirm-btn").addEventListener("click", async () => {
      try {
        const replayed = await api.confirmBooking(holdId, idempotencyKey);
        showToast(
          `Returned original booking ${replayed.booking_code} (idempotent_replay=${replayed.idempotent_replay}).`,
          "success"
        );
        renderConfirmationReceipt(replayed);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  };

  try {
    const hold = await api.getHold(holdId);
    if (hold.status === "confirmed") {
      try {
        const booking = await api.confirmBooking(holdId, idempotencyKey);
        renderConfirmationReceipt(booking);
        return;
      } catch {
        // Fall through to show hold status
      }
    }

    if (hold.status !== "active" || hold.remaining_seconds <= 0) {
      root.innerHTML = `
        <div class="container">
          <div class="card auth-wrap" style="max-width: 560px;">
            <span class="badge badge-danger">${escapeHtml(hold.status.toUpperCase())}</span>
            <h2 style="margin: 12px 0 8px;">Hold Is No Longer Active</h2>
            <p class="section-subtitle">
              This hold is currently <strong>${escapeHtml(hold.status)}</strong> and its seats have been released back to inventory.
            </p>
            <div style="margin-top: 18px; display: flex; gap: 10px;">
              <a href="#/events/${hold.event_id}" class="btn btn-primary">Reserve Again</a>
              <a href="#/my-bookings" class="btn btn-secondary">My Bookings</a>
            </div>
          </div>
        </div>
      `;
      return;
    }

    root.innerHTML = `
      <div class="container">
        <div class="card auth-wrap" style="max-width: 580px;">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px;">
            <span class="badge badge-warning">ACTIVE SEAT HOLD</span>
            <div class="countdown-clock" data-countdown-expires="${hold.expires_at}">
              ${formatCountdown(hold.remaining_seconds)}
            </div>
          </div>

          <h2 style="margin: 14px 0 6px;">Confirm Your Booking</h2>
          <p class="section-subtitle" style="margin-bottom: 18px;">
            Complete confirmation before the countdown reaches 00:00.
          </p>

          <div id="confirm-error" class="alert alert-error hidden"></div>

          <div style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 16px; margin-bottom: 18px;">
            <div style="font-size: 1.05rem; font-weight: 700;">${escapeHtml(hold.event_name)}</div>
            <div style="color: var(--text-secondary); font-size: 0.9rem; margin-top: 4px;">
              ${escapeHtml(hold.venue)} &bull; ${escapeHtml(formatDateTime(hold.event_date))}
            </div>
            <div style="margin-top: 12px; display: flex; gap: 18px; flex-wrap: wrap; font-size: 0.92rem;">
              <span><strong>Seats Held:</strong> ${hold.seat_count}</span>
              <span><strong>Idempotency Key:</strong> <span class="mono-code">${escapeHtml(idempotencyKey)}</span></span>
            </div>
          </div>

          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button id="confirm-booking-btn" class="btn btn-success btn-lg" style="flex: 1;">
              Confirm ${hold.seat_count} ${hold.seat_count === 1 ? "Seat" : "Seats"}
            </button>
            <button id="cancel-hold-confirm-page" class="btn btn-ghost-danger btn-lg">
              Cancel Hold
            </button>
          </div>
        </div>
      </div>
    `;

    mountCountdownTimers(() => {
      showToast("Hold expired before confirmation. Seats released.", "error");
      renderConfirmPage(root, holdId);
    });

    document.getElementById("confirm-booking-btn").addEventListener("click", async () => {
      const btn = document.getElementById("confirm-booking-btn");
      const errBox = document.getElementById("confirm-error");
      errBox.classList.add("hidden");
      btn.disabled = true;
      btn.textContent = "Confirming...";

      try {
        const booking = await api.confirmBooking(holdId, idempotencyKey);
        showToast(`Booking ${booking.booking_code} confirmed!`, "success");
        renderConfirmationReceipt(booking);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove("hidden");
        btn.disabled = false;
        btn.textContent = `Confirm ${hold.seat_count} ${hold.seat_count === 1 ? "Seat" : "Seats"}`;
      }
    });

    document.getElementById("cancel-hold-confirm-page").addEventListener("click", async () => {
      try {
        await api.cancelHold(holdId);
        showToast("Hold cancelled and seats released.", "success");
        navigate(`#/events/${hold.event_id}`);
      } catch (err) {
        showToast(err.message, "error");
        renderConfirmPage(root, holdId);
      }
    });
  } catch (err) {
    root.innerHTML = `
      <div class="container">
        <div class="alert alert-error">${escapeHtml(err.message)}</div>
        <a href="#/my-bookings" class="btn btn-secondary">Go to My Bookings</a>
      </div>
    `;
  }
}

export async function renderMyBookingsPage(root) {
  clearCountdownTimers();
  if (!isAuthenticated()) {
    sessionStorage.setItem("seatguard_redirect", "#/my-bookings");
    navigate("#/login");
    return;
  }

  let activeTab = "all";
  root.innerHTML = `<div class="container"><div class="card">Loading your holds and bookings...</div></div>`;

  const load = async () => {
    try {
      const data = await api.myBookings();

      const historyCount =
        data.cancelled_bookings.length + data.expired_holds.length + data.cancelled_holds.length;

      const renderActiveHolds = () => {
        if (!data.active_holds.length) {
          return `<div class="empty-state">No active seat holds right now.</div>`;
        }
        return `<div class="stack">${data.active_holds
          .map(
            (h) => `
          <div class="item-row">
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span class="badge badge-warning">ACTIVE HOLD</span>
                <strong>${escapeHtml(h.event_name)}</strong>
              </div>
              <div style="font-size: 0.88rem; color: var(--text-secondary); margin-top: 6px;">
                ${h.seat_count} seat(s) &bull; ${escapeHtml(h.venue)} &bull; ${escapeHtml(formatDateTime(h.event_date))}
              </div>
            </div>
            <div class="item-row-actions">
              <div class="countdown-clock" data-countdown-expires="${h.expires_at}">
                ${formatCountdown(h.remaining_seconds)}
              </div>
              <a href="#/confirm/${h.id}" class="btn btn-success btn-sm">Confirm</a>
              <button class="btn btn-ghost-danger btn-sm my-cancel-hold" data-id="${h.id}">Cancel Hold</button>
            </div>
          </div>
        `
          )
          .join("")}</div>`;
      };

      const renderConfirmedBookings = () => {
        if (!data.confirmed_bookings.length) {
          return `<div class="empty-state">No confirmed bookings yet.</div>`;
        }
        return `<div class="stack">${data.confirmed_bookings
          .map(
            (b) => `
          <div class="item-row">
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span class="badge badge-success">CONFIRMED</span>
                <span class="mono-code">${escapeHtml(b.booking_code)}</span>
                <strong>${escapeHtml(b.event_name)}</strong>
              </div>
              <div style="font-size: 0.88rem; color: var(--text-secondary); margin-top: 6px;">
                ${b.seat_count} seat(s) &bull; ${escapeHtml(b.venue)} &bull; ${escapeHtml(formatDateTime(b.event_date))}
              </div>
            </div>
            <div class="item-row-actions">
              <a href="#/events/${b.event_id}" class="btn btn-secondary btn-sm">View Event</a>
              <button class="btn btn-ghost-danger btn-sm my-cancel-booking" data-id="${b.id}" data-code="${escapeHtml(b.booking_code)}">
                Cancel Booking
              </button>
            </div>
          </div>
        `
          )
          .join("")}</div>`;
      };

      const renderHistory = () => {
        const items = [
          ...data.cancelled_bookings.map((b) => ({
            badgeClass: "badge-danger",
            statusLabel: "CANCELLED BOOKING",
            title: b.event_name,
            detail: `Code ${b.booking_code} • ${b.seat_count} seat(s) • Cancelled ${formatDateTime(b.cancelled_at)}`,
          })),
          ...data.expired_holds.map((h) => ({
            badgeClass: "badge-neutral",
            statusLabel: "EXPIRED HOLD",
            title: h.event_name,
            detail: `${h.seat_count} seat(s) • Expired at ${formatDateTime(h.expires_at)}`,
          })),
          ...data.cancelled_holds.map((h) => ({
            badgeClass: "badge-neutral",
            statusLabel: "CANCELLED HOLD",
            title: h.event_name,
            detail: `${h.seat_count} seat(s) • Released back to inventory`,
          })),
        ];
        if (!items.length) {
          return `<div class="empty-state">No cancelled or expired records yet.</div>`;
        }
        return `<div class="stack">${items
          .map(
            (item) => `
          <div class="item-row">
            <div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span class="badge ${item.badgeClass}">${item.statusLabel}</span>
                <strong>${escapeHtml(item.title)}</strong>
              </div>
              <div style="font-size: 0.86rem; color: var(--text-secondary); margin-top: 6px;">
                ${escapeHtml(item.detail)}
              </div>
            </div>
          </div>
        `
          )
          .join("")}</div>`;
      };

      root.innerHTML = `
        <div class="container">
          <div class="section-head" style="margin-top: 0;">
            <div>
              <h2>My Bookings &amp; Holds</h2>
              <p class="section-subtitle">Manage active 2-minute holds, confirmed tickets, and released reservations.</p>
            </div>
            <a href="#/events" class="btn btn-primary">Browse Events</a>
          </div>

          <div class="tabs">
            <button class="tab-btn ${activeTab === "all" ? "active" : ""}" data-tab="all">
              All Overview
            </button>
            <button class="tab-btn ${activeTab === "holds" ? "active" : ""}" data-tab="holds">
              Active Holds (${data.active_holds.length})
            </button>
            <button class="tab-btn ${activeTab === "confirmed" ? "active" : ""}" data-tab="confirmed">
              Confirmed (${data.confirmed_bookings.length})
            </button>
            <button class="tab-btn ${activeTab === "history" ? "active" : ""}" data-tab="history">
              Cancelled &amp; Expired (${historyCount})
            </button>
          </div>

          <div id="my-bookings-sections" class="stack" style="gap: 28px;">
            ${
              activeTab === "all" || activeTab === "holds"
                ? `<section><h3 style="margin: 0 0 12px;">Active Holds (${data.active_holds.length})</h3>${renderActiveHolds()}</section>`
                : ""
            }
            ${
              activeTab === "all" || activeTab === "confirmed"
                ? `<section><h3 style="margin: 0 0 12px;">Confirmed Bookings (${data.confirmed_bookings.length})</h3>${renderConfirmedBookings()}</section>`
                : ""
            }
            ${
              activeTab === "all" || activeTab === "history"
                ? `<section><h3 style="margin: 0 0 12px;">Cancelled &amp; Expired (${historyCount})</h3>${renderHistory()}</section>`
                : ""
            }
          </div>
        </div>
      `;

      document.querySelectorAll(".tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeTab = btn.getAttribute("data-tab");
          load();
        });
      });

      document.querySelectorAll(".my-cancel-hold").forEach((btn) => {
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          try {
            await api.cancelHold(btn.getAttribute("data-id"));
            showToast("Hold cancelled and seats released.", "success");
            load();
          } catch (err) {
            showToast(err.message, "error");
            load();
          }
        });
      });

      document.querySelectorAll(".my-cancel-booking").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const code = btn.getAttribute("data-code");
          if (!window.confirm(`Cancel confirmed booking ${code}? Your seats will be released.`)) {
            return;
          }
          btn.disabled = true;
          try {
            await api.cancelBooking(btn.getAttribute("data-id"));
            showToast(`Booking ${code} cancelled and seats released.`, "success");
            load();
          } catch (err) {
            showToast(err.message, "error");
            load();
          }
        });
      });

      mountCountdownTimers(() => {
        showToast("An active hold expired — status updated.", "info");
        load();
      });
    } catch (err) {
      root.innerHTML = `<div class="container"><div class="alert alert-error">${escapeHtml(err.message)}</div></div>`;
    }
  };

  await load();
}

export async function renderOrganiserPage(root) {
  clearCountdownTimers();
  if (!isAuthenticated()) {
    sessionStorage.setItem("seatguard_redirect", "#/organiser");
    navigate("#/login");
    return;
  }

  if (!isOrganiser()) {
    root.innerHTML = `
      <div class="container">
        <div class="card auth-wrap" style="max-width: 560px;">
          <span class="badge badge-danger">ORGANISER ROLE REQUIRED</span>
          <h2 style="margin: 12px 0 8px;">Access Restricted</h2>
          <p class="section-subtitle">
            You are signed in as <strong>${escapeHtml(authState.user.email)}</strong> (${escapeHtml(authState.user.role)}).
            Only organiser accounts can create and manage events.
          </p>
          <a href="#/events" class="btn btn-primary" style="margin-top: 14px;">Browse Events</a>
        </div>
      </div>
    `;
    return;
  }

  const defaultDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const defaultLocalIso = new Date(defaultDate.getTime() - defaultDate.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);

  root.innerHTML = `
    <div class="container">
      <div class="section-head" style="margin-top: 0;">
        <div>
          <h2>Organiser Dashboard</h2>
          <p class="section-subtitle">Create fixed-capacity events and monitor real-time seat reconciliation.</p>
        </div>
        <button id="org-refresh" class="btn btn-secondary">Refresh Metrics</button>
      </div>

      <div class="details-layout" style="grid-template-columns: 1fr 1.35fr;">
        <div class="card">
          <h3 style="margin-top: 0;">Create New Event</h3>
          <div id="org-error" class="alert alert-error hidden"></div>
          <form id="create-event-form">
            <div class="form-group">
              <label class="form-label" for="ev-name">Event Name</label>
              <input class="form-control" id="ev-name" type="text" required minlength="3" maxlength="200" placeholder="Tech Summit Keynote 2026" />
            </div>
            <div class="form-group">
              <label class="form-label" for="ev-venue">Venue</label>
              <input class="form-control" id="ev-venue" type="text" required minlength="2" maxlength="200" placeholder="Grand Auditorium, Hall A" />
            </div>
            <div class="form-row-2">
              <div class="form-group">
                <label class="form-label" for="ev-date">Event Date &amp; Time</label>
                <input class="form-control" id="ev-date" type="datetime-local" required value="${defaultLocalIso}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="ev-capacity">Fixed Seat Capacity</label>
                <input class="form-control" id="ev-capacity" type="number" required min="1" max="100000" value="50" />
              </div>
            </div>
            <div class="form-group">
              <label class="form-label" for="ev-desc">Description</label>
              <textarea class="form-control" id="ev-desc" required minlength="10" placeholder="Describe the event schedule, speakers, and admission details..."></textarea>
            </div>
            <button type="submit" id="ev-submit" class="btn btn-primary btn-lg" style="width: 100%;">
              Publish Event
            </button>
          </form>
        </div>

        <div>
          <h3 style="margin-top: 0;">Your Managed Events</h3>
          <div id="org-events-list" class="stack">
            <div class="card">Loading your events...</div>
          </div>
        </div>
      </div>
    </div>
  `;

  const loadMyEvents = async () => {
    const list = document.getElementById("org-events-list");
    if (!list) return;
    try {
      const events = await api.listMyEvents();
      if (!events.length) {
        list.innerHTML = `
          <div class="empty-state">
            <h3>No events created yet</h3>
            <p>Use the form on the left to publish your first limited-capacity event.</p>
          </div>
        `;
        return;
      }
      list.innerHTML = events
        .map(
          (ev) => `
        <div class="card">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap;">
            <div>
              <h4 style="margin: 0 0 4px; font-size: 1.08rem;">${escapeHtml(ev.name)}</h4>
              <div style="font-size: 0.85rem; color: var(--text-secondary);">
                ${escapeHtml(ev.venue)} &bull; ${escapeHtml(formatDateTime(ev.event_date))}
              </div>
            </div>
            <div style="display: flex; gap: 8px; align-items: center;">
              ${getAvailabilityBadge(ev)}
              <a href="#/events/${ev.id}" class="btn btn-secondary btn-sm">Open</a>
            </div>
          </div>
          <div style="margin-top: 12px;">
            ${renderInventoryBar(ev)}
          </div>
          <div style="margin-top: 10px; font-size: 0.8rem; color: var(--text-muted); display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
            <span>Active Holds: ${ev.active_holds_count} (${ev.active_holds_seats} seats)</span>
            <span>Confirmed Bookings: ${ev.confirmed_bookings_count} (${ev.confirmed_seats} seats)</span>
            <span style="color: ${ev.reconciled ? "var(--success)" : "var(--danger)"}; font-weight: 600;">
              ${ev.reconciled ? "Reconciled ✓" : "Out of Sync"}
            </span>
          </div>
        </div>
      `
        )
        .join("");
    } catch (err) {
      list.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  };

  document.getElementById("org-refresh").addEventListener("click", () => {
    loadMyEvents();
    showToast("Organiser metrics refreshed.");
  });

  document.getElementById("create-event-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errBox = document.getElementById("org-error");
    const submitBtn = document.getElementById("ev-submit");
    errBox.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Publishing...";

    try {
      const localVal = document.getElementById("ev-date").value;
      const isoDate = new Date(localVal).toISOString();
      const payload = {
        name: document.getElementById("ev-name").value.trim(),
        venue: document.getElementById("ev-venue").value.trim(),
        event_date: isoDate,
        total_capacity: parseInt(document.getElementById("ev-capacity").value, 10),
        description: document.getElementById("ev-desc").value.trim(),
      };
      await api.createEvent(payload);
      showToast("Event published successfully!", "success");
      document.getElementById("ev-name").value = "";
      document.getElementById("ev-desc").value = "";
      await loadMyEvents();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Publish Event";
    }
  });

  await loadMyEvents();
}
