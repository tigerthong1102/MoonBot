import { useState } from "react";
import { ChartNoAxesColumn, UserRound } from "lucide-react";
import { activeLocale, t } from "@/lib/i18n";
import { inviteEdition } from "../../shared/friend-invite";
import { FriendInviteDialog } from "./FriendInviteDialog";
import { FriendSpark } from "./FriendSpark";
import { SidebarPopoverMenu } from "./SidebarPopoverMenu";

export default function BrowserProfileMenu({ email, openAccount, beforeInvite }: {
  email: string;
  openAccount(): void;
  beforeInvite(): void;
}) {
  const [inviting, setInviting] = useState(false);
  const { strings, id } = inviteEdition(activeLocale());
  return <>
    <SidebarPopoverMenu
      width={272}
      ariaLabel={t("sidebar.profile.you")}
      triggerLabel={email}
      triggerTitle={email}
      triggerClassName="grid size-11 shrink-0 place-items-center rounded-full bg-ink/[0.06] text-ink-secondary hover:bg-ink/10"
      renderTrigger={() => <UserRound size={18} aria-hidden="true" />}
      items={[
        { key:"account", label:email, icon:<UserRound size={16}/>, onSelect:openAccount, wrap:true },
        { key:"invite-friends", label:strings.menu, icon:<FriendSpark size={16}/>, separatorBefore:true, wrap:true,
          onSelect:() => { beforeInvite(); setInviting(true); } },
        { key:"referrals", label:strings.dashboard, icon:<ChartNoAxesColumn size={16}/>, wrap:true,
          onSelect:() => window.open("https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account#referrals=" + id,
            "_blank","noopener,noreferrer") },
      ]}
    />
    {inviting && <FriendInviteDialog sender={email} close={() => setInviting(false)} />}
  </>;
}
