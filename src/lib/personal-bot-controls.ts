import { createContext, useContext } from "react";

// A private API-key workspace can organize its own bots. This is deliberately
// separate from admin, people, sharing, connection and account permissions.
export const PersonalBotControls = createContext(false);

function useHostedBotControls() {
  return useContext(PersonalBotControls);
}

export const usePersonalBotControls = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? useHostedBotControls : () => false;
