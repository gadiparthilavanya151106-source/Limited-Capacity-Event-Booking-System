import { api } from "./api.js";
import { authState, clearSession, isAuthenticated, isOrganiser, restoreSession } from "./auth.js";
import { escapeHtml, showToast } from "./components.js";
import {
  renderConfirmPage,
  renderEventDetailsPage,
  renderEventsPage,
  renderLandingPage,
  renderLoginPage,
  renderMyBookingsPage,
  renderOrganiserPage,
  renderRegisterPage,
} from "./pages.js";

function renderNav() {
  const hash = window.location.hash || "#/";
  const navLinksEl = document.getElementById("nav-links");
  const navActionsEl = document.getElementById("nav-actions");
  const mobileDrawer = document.getElementById("mobile-drawer");

  const links = [
    { href: "#/", label: "Home", active: hash === "#/" || hash === "" },
    { href: "#/events", label: "Events", active: hash.startsWith("#/events") },
  ];

  if (isAuthenticated()) {
    links.push({
      href: "#/my-bookings",
      label: "My Bookings",
      active: hash.startsWith("#/my-bookings") || hash.startsWith("#/confirm"),
    });
  }
  if (isOrganiser()) {
    links.push({
      href: "#/organiser",
      label: "Organiser Console",
      active: hash.startsWith("#/organiser"),
    });
  }

  navLinksEl.innerHTML = links
    .map((l) => `<a href="${l.href}" class="nav-link ${l.active ? "active" : ""}">${l.label}</a>`)
    .join("");

  if (isAuthenticated()) {
    navActionsEl.innerHTML = `
      <div class="user-pill">
        <span>${escapeHtml(authState.user.name)}</span>
        <span class="role-chip">${escapeHtml(authState.user.role)}</span>
      </div>
      <button id="logout-btn" class="btn btn-secondary btn-sm">Sign Out</button>
    `;
  } else {
    navActionsEl.innerHTML = `
      <a href="#/login" class="btn btn-secondary btn-sm">Sign In</a>
      <a href="#/register" class="btn btn-primary btn-sm">Register</a>
    `;
  }

  mobileDrawer.innerHTML = `
    ${links.map((l) => `<a href="${l.href}" class="nav-link ${l.active ? "active" : ""}">${l.label}</a>`).join("")}
    <div style="border-top: 1px solid var(--border); padding-top: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
      ${
        isAuthenticated()
          ? `<span class="user-pill">${escapeHtml(authState.user.name)} (${escapeHtml(authState.user.role)})</span>
             <button id="mobile-logout-btn" class="btn btn-secondary btn-sm">Sign Out</button>`
          : `<a href="#/login" class="btn btn-secondary btn-sm">Sign In</a>
             <a href="#/register" class="btn btn-primary btn-sm">Register</a>`
      }
    </div>
  `;

  const handleLogout = () => {
    clearSession();
    renderNav();
    showToast("Signed out.");
    window.location.hash = "#/";
  };

  document.getElementById("logout-btn")?.addEventListener("click", handleLogout);
  document.getElementById("mobile-logout-btn")?.addEventListener("click", handleLogout);
  mobileDrawer.querySelectorAll("a").forEach((a) => {
    a.addEventListener("click", () => mobileDrawer.classList.add("hidden"));
  });
}

async function route() {
  renderNav();
  const root = document.getElementById("app-main");
  const hash = window.location.hash || "#/";
  const path = hash.replace(/^#/, "");

  if (path === "/" || path === "") {
    await renderLandingPage(root);
    return;
  }
  if (path === "/login") {
    await renderLoginPage(root, renderNav);
    return;
  }
  if (path === "/register") {
    await renderRegisterPage(root, renderNav);
    return;
  }
  if (path === "/events") {
    await renderEventsPage(root);
    return;
  }
  if (path.startsWith("/events/")) {
    const eventId = path.slice("/events/".length);
    await renderEventDetailsPage(root, eventId);
    return;
  }
  if (path.startsWith("/confirm/")) {
    const holdId = path.slice("/confirm/".length);
    await renderConfirmPage(root, holdId);
    return;
  }
  if (path === "/my-bookings") {
    await renderMyBookingsPage(root);
    return;
  }
  if (path === "/organiser") {
    await renderOrganiserPage(root);
    return;
  }

  root.innerHTML = `
    <div class="container">
      <div class="empty-state">
        <h2>Page Not Found</h2>
        <p>The page you requested does not exist.</p>
        <a href="#/" class="btn btn-primary" style="margin-top: 8px;">Return Home</a>
      </div>
    </div>
  `;
}

async function checkApiHealth() {
  const footerHealth = document.getElementById("footer-health");
  if (!footerHealth) return;
  try {
    const res = await api.health();
    footerHealth.innerHTML = `<span class="badge badge-success">API &amp; PostgreSQL Connected (${escapeHtml(res.status)})</span>`;
  } catch {
    footerHealth.innerHTML = `<span class="badge badge-danger">API Offline</span>`;
  }
}

async function boot() {
  const menuBtn = document.getElementById("mobile-menu-btn");
  const drawer = document.getElementById("mobile-drawer");
  menuBtn?.addEventListener("click", () => {
    const isHidden = drawer.classList.toggle("hidden");
    menuBtn.setAttribute("aria-expanded", String(!isHidden));
  });

  await restoreSession();
  window.addEventListener("hashchange", route);
  await Promise.all([route(), checkApiHealth()]);
}

boot();
