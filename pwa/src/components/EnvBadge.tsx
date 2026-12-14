import { getAppEnv } from "@/utils/appEnv";

const APP_ENV = getAppEnv();

/** The LOCAL / DEV tag on the bottom navigation; nothing in production. */
export function EnvBadge() {
  if (APP_ENV === "prod") return null;
  return (
    <span
      className={`absolute -top-2 right-2 text-xs font-bold px-1.5 py-0 rounded-full leading-4 ${
        APP_ENV === "local"
          ? "bg-red-100 text-red-700 border border-red-300"
          : "bg-blue-100 text-blue-700 border border-blue-300"
      }`}
    >
      {APP_ENV === "local" ? "LOCAL" : "DEV"}
    </span>
  );
}
