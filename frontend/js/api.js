const BASE_URL = (window.APP_CONFIG && window.APP_CONFIG.API_BASE_URL)
  ? window.APP_CONFIG.API_BASE_URL.replace(/\/+$/, "")
  : "";

export class ApiError extends Error {
  constructor(message, status, payload = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

function getToken() {
  return localStorage.getItem("seatguard_token");
}

function formatErrorDetail(detail) {
  if (!detail) return "Request failed.";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((err) => {
        const loc = Array.isArray(err.loc) ? err.loc.slice(1).join(".") : "";
        return loc ? `${loc}: ${err.msg}` : err.msg;
      })
      .join(" | ");
  }
  return JSON.stringify(detail);
}

async function request(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  const token = getToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
  });

  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { detail: text };
    }
  }

  if (!response.ok) {
    const message = formatErrorDetail(data?.detail) || `HTTP ${response.status}`;
    throw new ApiError(message, response.status, data);
  }

  return data;
}

export const api = {
  health: () => request("/api/health", { method: "GET" }),

  register: (payload) =>
    request("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  login: (payload) =>
    request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  me: () => request("/api/auth/me", { method: "GET" }),

  listEvents: () => request("/api/events", { method: "GET" }),

  listMyEvents: () => request("/api/events/mine", { method: "GET" }),

  createEvent: (payload) =>
    request("/api/events", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getEvent: (eventId) => request(`/api/events/${eventId}`, { method: "GET" }),

  createHold: (payload) =>
    request("/api/holds", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getHold: (holdId) => request(`/api/holds/${holdId}`, { method: "GET" }),

  cancelHold: (holdId) =>
    request(`/api/holds/${holdId}/cancel`, { method: "POST" }),

  confirmBooking: (holdId, idempotencyKey) =>
    request("/api/bookings/confirm", {
      method: "POST",
      headers: {
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        hold_id: holdId,
        idempotency_key: idempotencyKey,
      }),
    }),

  cancelBooking: (bookingId) =>
    request(`/api/bookings/${bookingId}/cancel`, { method: "POST" }),

  myBookings: () => request("/api/bookings/my", { method: "GET" }),
};
