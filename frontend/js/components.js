export function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatDateTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  return date.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatCountdown(totalSeconds) {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(clamped / 60)).padStart(2, "0");
  const secs = String(clamped % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export function showToast(message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

export function getAvailabilityBadge(event) {
  if (event.available_seats <= 0) {
    return `<span class="badge badge-danger">Sold Out</span>`;
  }
  const ratio = event.available_seats / event.total_capacity;
  if (ratio <= 0.2 || event.available_seats <= 5) {
    return `<span class="badge badge-warning">Filling Fast (${event.available_seats} left)</span>`;
  }
  return `<span class="badge badge-success">${event.available_seats} Available</span>`;
}

export function renderInventoryBar(event) {
  const total = Math.max(1, event.total_capacity);
  const confirmedPct = Math.min(100, (event.confirmed_seats / total) * 100);
  const heldPct = Math.min(100 - confirmedPct, (event.active_holds_seats / total) * 100);

  return `
    <div class="inventory-bar" title="Confirmed: ${event.confirmed_seats}, Active Holds: ${event.active_holds_seats}, Available: ${event.available_seats}">
      <div class="bar-confirmed" style="width: ${confirmedPct.toFixed(1)}%"></div>
      <div class="bar-held" style="width: ${heldPct.toFixed(1)}%"></div>
    </div>
    <div class="inventory-stats">
      <div class="stat-cell">
        <strong>${event.total_capacity}</strong>
        <span>Capacity</span>
      </div>
      <div class="stat-cell">
        <strong style="color: var(--success)">${event.available_seats}</strong>
        <span>Available</span>
      </div>
      <div class="stat-cell">
        <strong style="color: var(--warning)">${event.active_holds_seats}</strong>
        <span>Held</span>
      </div>
      <div class="stat-cell">
        <strong style="color: var(--primary)">${event.confirmed_seats}</strong>
        <span>Confirmed</span>
      </div>
    </div>
  `;
}

export function renderEventCard(event) {
  return `
    <article class="card event-card">
      <div>
        <div class="event-card-top">
          <span class="badge badge-neutral">${escapeHtml(event.venue)}</span>
          ${getAvailabilityBadge(event)}
        </div>
        <h3 class="event-title">${escapeHtml(event.name)}</h3>
        <div class="event-meta">
          <span>Date: ${escapeHtml(formatDateTime(event.event_date))}</span>
          <span>Organiser: ${escapeHtml(event.organiser_name)}</span>
        </div>
        <p class="event-desc">${escapeHtml(event.description)}</p>
      </div>
      <div>
        ${renderInventoryBar(event)}
        <div style="margin-top: 14px;">
          <a href="#/events/${event.id}" class="btn btn-primary" style="width: 100%;">
            ${event.available_seats > 0 ? "View &amp; Hold Seats" : "View Event Details"}
          </a>
        </div>
      </div>
    </article>
  `;
}

let activeIntervalId = null;

export function clearCountdownTimers() {
  if (activeIntervalId !== null) {
    clearInterval(activeIntervalId);
    activeIntervalId = null;
  }
}

export function mountCountdownTimers(onAnyExpired) {
  clearCountdownTimers();
  let expirationFired = false;

  const tick = () => {
    const nodes = document.querySelectorAll("[data-countdown-expires]");
    if (!nodes.length) return;

    const nowMs = Date.now();
    nodes.forEach((node) => {
      const expiresMs = Date.parse(node.getAttribute("data-countdown-expires"));
      const remainingSec = Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
      node.textContent = formatCountdown(remainingSec);
      if (remainingSec <= 30) {
        node.classList.add("urgent");
      } else {
        node.classList.remove("urgent");
      }
      if (remainingSec <= 0 && !expirationFired) {
        expirationFired = true;
        if (typeof onAnyExpired === "function") {
          setTimeout(() => onAnyExpired(), 900);
        }
      }
    });
  };

  tick();
  activeIntervalId = setInterval(tick, 1000);
}
