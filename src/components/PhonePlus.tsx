import type { ComponentProps } from "react";

import { ComposerPlusMenu } from "./ComposerPlusMenu";
import { usePlaceMenuItem } from "./PlaceChip";

type PhonePlusProps = Pick<ComponentProps<typeof ComposerPlusMenu>, "onConnectApps" | "webFind" | "onVoice" | "onMedia" | "onAttach" | "goal" | "teach" | "approval" | "callBotId" | "quiet">;

function PhonePlusWithPlace({ place, quiet, ...rest }: PhonePlusProps & { place: Parameters<typeof usePlaceMenuItem>[0] }) {
  const item = usePlaceMenuItem(place);
  return <ComposerPlusMenu {...rest} extraItems={[item]} circle={!quiet} quiet={quiet} />;
}

export function PhonePlus({ place, quiet, ...rest }: PhonePlusProps & { place?: Parameters<typeof usePlaceMenuItem>[0] }) {
  return place ? <PhonePlusWithPlace place={place} quiet={quiet} {...rest} /> : <ComposerPlusMenu {...rest} circle={!quiet} quiet={quiet} />;
}
