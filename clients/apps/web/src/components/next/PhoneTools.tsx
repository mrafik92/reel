import { type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Icon } from "@reel/ui";
import { currentUser, isAdmin, logout } from "../../lib/auth";
import { href } from "../../lib/mode";
import { AccountMenu } from "../AccountMenu";

/**
 * The right end of the phone Home's top bar (#359, design doc §6): search and the profile, next to the
 * logo. Phones have no top navigation (the bottom bar, A47), so this is the profile's only place there;
 * it opens the same account menu as the desktop top bar. Hidden on desktop and TV with the bar itself.
 */
export function PhoneTools(): JSX.Element {
  const navigate = useNavigate();
  return (
    <div class="phonetools">
      <a class="phonetools__btn" href={href("/search")} aria-label="Search">
        <Icon name="search" />
      </a>
      <AccountMenu
        username={currentUser()?.username}
        settingsPath={isAdmin() ? "/admin" : "/settings/playback"}
        onSignOut={() => void logout().then(() => navigate("/login"))}
        align="right"
      />
    </div>
  );
}
