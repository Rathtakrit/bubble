import type { Company, Deal, ValuePoint } from "../lib/data-state.ts";
import { dayLayouts, packDayLayouts } from "../lib/layout.ts";

export type LayoutRequest = {
  companies: Company[];
  values: readonly ValuePoint[];
  deals: Deal[];
  firstDay: string;
  lastDay: string;
  packed?: boolean;
};

self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const { companies, values, deals, firstDay, lastDay, packed } = event.data;
  const layouts = dayLayouts(companies, values, deals, lastDay, firstDay);
  if (packed) {
    const result = packDayLayouts(layouts);
    self.postMessage(result, { transfer: [result.coords.buffer] });
    return;
  }
  self.postMessage(layouts);
};
