import { boomIndicator } from "./boom";
import { dayMapIndicator } from "./dayMap";
import { emaIndicator } from "./ema";
import { ictSetupBuilderIndicator } from "./ictSetupBuilder";
import { ifvgIndicator } from "./ifvg";
import { litFrameworkIndicator } from "./litFramework";
import { lrlrIndicator } from "./lrlr";
import { pattySwingIndicator } from "./pattySwing";
import {
  atrIndicator,
  bollingerIndicator,
  macdIndicator,
  openingRangeIndicator,
  prevDayIndicator,
  rsiIndicator,
  sessionLevelsIndicator,
  smaIndicator,
  volumeIndicator,
} from "./standard";
import { relevantSwingsIndicator } from "./relevantSwings";
import { sevenHIndicator } from "./sevenH";
import { autoOteIndicator } from "./autoOte";
import { nyOvernightProfileIndicator, sessionProfilesIndicator } from "./sessionProfiles";
import type { IndicatorDefinition, IndicatorInstance } from "./types";
import { tzoneInIndicator } from "./tzoneIn";
import { volumeRightIndicator } from "./volumeRight";
import { vshapesIndicator } from "./vshapes";
import { vwapIndicator } from "./vwap";

// To add an indicator: write a definition file beside this one and list it here.
export const INDICATORS: IndicatorDefinition[] = [
  volumeIndicator,
  vwapIndicator,
  emaIndicator,
  smaIndicator,
  bollingerIndicator,
  rsiIndicator,
  macdIndicator,
  atrIndicator,
  prevDayIndicator,
  openingRangeIndicator,
  sessionLevelsIndicator,
  dayMapIndicator,
  relevantSwingsIndicator,
  sessionProfilesIndicator,
  nyOvernightProfileIndicator,
  volumeRightIndicator,
  ifvgIndicator,
  pattySwingIndicator,
  ictSetupBuilderIndicator,
  vshapesIndicator,
  tzoneInIndicator,
  lrlrIndicator,
  litFrameworkIndicator,
  boomIndicator,
  sevenHIndicator,
  autoOteIndicator,
];

export function getIndicator(id: string): IndicatorDefinition | undefined {
  return INDICATORS.find((indicator) => indicator.id === id);
}

export function createInstance(definition: IndicatorDefinition): IndicatorInstance {
  return {
    instanceId: `${definition.id}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    definitionId: definition.id,
    params: { ...definition.defaults },
    visible: true,
  };
}
