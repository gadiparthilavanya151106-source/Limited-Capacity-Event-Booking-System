import { api } from "./api.js";

const TOKEN_KEY = "seatguard_token";
const USER_KEY = "seatguard_user";

export const authState = {
  token: localStorage.getItem(TOKEN_KEY),
  user: (() => {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  })(),
};

export function isAuthenticated() {
  return Boolean(authState.token && authState.user);
}

export function isOrganiser() {
  return Boolean(authState.user && authState.user.role === "organiser");
}

export function setSession(authResponse) {
  authState.token = authResponse.access_token;
  authState.user = authResponse.user;
  localStorage.setItem(TOKEN_KEY, authResponse.access_token);
  localStorage.setItem(USER_KEY, JSON.stringify(authResponse.user));
}

export function clearSession() {
  authState.token = null;
  authState.user = null;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function restoreSession() {
  if (!authState.token) {
    clearSession();
    return null;
  }
  try {
    const user = await api.me();
    authState.user = user;
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    return user;
  } catch {
    clearSession();
    return null;
  }
}
