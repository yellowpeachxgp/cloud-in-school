import { ShiftService } from "../../../../packages/shifts/src/index.mjs";
import { route } from "./route-table.mjs";

export function createShiftRoutes({ store, community }) {
  const shifts = new ShiftService(store, community);
  const root = "/api/v1/groups/{groupId}/shifts";
  const week = root + "/{weekStart}";
  const handle = Object.assign(request => shifts.handle(request), { strictJson: true });
  return [
    route("GET", root, "getGroupShifts", "bearer", handle),
    route("POST", root, "manageGroupShifts", "bearer", handle),
    route("GET", week, "getGroupShiftWeek", "bearer", handle),
    route("POST", week, "updateGroupShiftWeek", "bearer", handle),
    route("GET", week + "/export", "exportGroupShiftWeek", "bearer", request => shifts.handle(request, true))
  ];
}
