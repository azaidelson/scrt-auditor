import type { ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { ShieldIcon, LogOutIcon } from "./icons.js";
import { Button } from "./Button.js";

export interface AppShellNavLink {
  to: string;
  label: string;
}

export interface AppShellProps {
  children: ReactNode;
  user?: { email: string } | null;
  onLogout?: () => void;
  navLinks?: AppShellNavLink[];
}

/** Top bar (wordmark + logo, nav links, user email + logout) plus a responsive
 * max-width content container. Used for authenticated pages like the dashboard. */
export function AppShell({ children, user, onLogout, navLinks = [] }: AppShellProps) {
  return (
    <div>
      <header className="ui-shell-header">
        <div className="ui-shell-header__inner">
          <Link to="/" className="ui-shell-brand">
            <ShieldIcon />
            <span>SCRT Auditor</span>
          </Link>
          {navLinks.length > 0 && (
            <nav className="ui-shell-nav">
              {navLinks.map((link) => (
                <NavLink
                  key={link.to}
                  to={link.to}
                  end={link.to === "/"}
                  className={({ isActive }) => (isActive ? "active" : undefined)}
                >
                  {link.label}
                </NavLink>
              ))}
            </nav>
          )}
          {user && (
            <div className="ui-shell-user">
              <span>{user.email}</span>
              {onLogout && (
                <Button variant="ghost" size="sm" onClick={onLogout}>
                  <LogOutIcon />
                  Log out
                </Button>
              )}
            </div>
          )}
        </div>
      </header>
      <main className="ui-shell-main">{children}</main>
    </div>
  );
}
