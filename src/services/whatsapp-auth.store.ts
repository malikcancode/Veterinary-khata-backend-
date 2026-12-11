/**
 * Keeps the linked WhatsApp login in MongoDB instead of files on disk, so it
 * survives redeploys and restarts on hosts without a persistent disk (e.g.
 * Render's free plan). Same layout as Baileys' multi-file store: one
 * document for the credentials and one per signal key.
 */
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type SignalDataSet,
  type SignalDataTypeMap,
} from "@whiskeysockets/baileys";
import { Schema, model } from "mongoose";

const waAuthSchema = new Schema(
  {
    _id: { type: String, required: true },
    data: { type: String, required: true },
  },
  { versionKey: false, timestamps: { createdAt: false, updatedAt: true } },
);
const WaAuth = model("WaAuth", waAuthSchema, "whatsapp_auth");

const CREDS = "creds";

async function read<T>(id: string): Promise<T | null> {
  const doc = await WaAuth.findById(id).lean();
  return doc ? (JSON.parse(doc.data, BufferJSON.reviver) as T) : null;
}

export async function useMongoAuthState() {
  const creds = (await read<AuthenticationCreds>(CREDS)) ?? initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          const docs = await WaAuth.find({
            _id: { $in: ids.map((id) => `${type}-${id}`) },
          }).lean();
          const byId = new Map(docs.map((d) => [d._id, d.data]));
          for (const id of ids) {
            const raw = byId.get(`${type}-${id}`);
            if (!raw) continue;
            let value = JSON.parse(raw, BufferJSON.reviver);
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            out[id] = value;
          }
          return out;
        },
        set: async (data: SignalDataSet) => {
          const ops = [];
          for (const category in data) {
            const entries = data[category as keyof SignalDataSet] ?? {};
            for (const id in entries) {
              const value = entries[id];
              const key = `${category}-${id}`;
              ops.push(
                value
                  ? {
                      updateOne: {
                        filter: { _id: key },
                        update: {
                          $set: {
                            data: JSON.stringify(value, BufferJSON.replacer),
                          },
                        },
                        upsert: true,
                      },
                    }
                  : { deleteOne: { filter: { _id: key } } },
              );
            }
          }
          if (ops.length) await WaAuth.bulkWrite(ops as never, { ordered: false });
        },
      },
    },
    saveCreds: async () => {
      await WaAuth.updateOne(
        { _id: CREDS },
        { $set: { data: JSON.stringify(creds, BufferJSON.replacer) } },
        { upsert: true },
      );
    },
  };
}

/** True once a phone has finished linking (not just a half-made QR session). */
export async function hasSavedLogin() {
  const creds = await read<AuthenticationCreds>(CREDS);
  return Boolean(creds?.me?.id);
}

/** Linked number and name from the saved login, or null when none. */
export async function savedLoginInfo() {
  const creds = await read<AuthenticationCreds>(CREDS);
  const id = creds?.me?.id;
  if (!id) return null;
  return {
    phone: id.split(":")[0]?.split("@")[0] || null,
    name: creds?.me?.name ?? null,
  };
}

/** Forgets the linked login completely. */
export async function clearSavedLogin() {
  await WaAuth.deleteMany({});
}

/* ---- linking progress, shared between serverless instances ---- */

/**
 * On Vercel the request that starts linking and the requests that poll for
 * the QR can run on different instances, so the progress lives here.
 * `attempt` names the current try; a newer try or a cancel replaces it.
 */
export type SharedLinkState = {
  attempt: string;
  status: string;
  qr: string | null;
  pairingCode: string | null;
  error: string | null;
  updatedAt: Date;
};

const waLinkSchema = new Schema(
  {
    _id: { type: String, required: true },
    attempt: { type: String, required: true },
    status: { type: String, required: true },
    qr: { type: String, default: null },
    pairingCode: { type: String, default: null },
    error: { type: String, default: null },
  },
  { versionKey: false, timestamps: { createdAt: false, updatedAt: true } },
);
const WaLinkState = model("WaLinkState", waLinkSchema, "whatsapp_link_state");
const LINK_STATE = "state";

export async function readLinkState(): Promise<SharedLinkState | null> {
  return WaLinkState.findById(LINK_STATE).lean<SharedLinkState>();
}

/** Starts a new linking try, replacing any earlier one. */
export async function beginLinkState(attempt: string) {
  await WaLinkState.replaceOne(
    { _id: LINK_STATE },
    { attempt, status: "INITIALIZING", qr: null, pairingCode: null, error: null },
    { upsert: true },
  );
}

/** Updates the try's progress; ignored once a newer try or a cancel replaced it. */
export async function updateLinkState(
  attempt: string,
  patch: Partial<Omit<SharedLinkState, "attempt" | "updatedAt">>,
) {
  await WaLinkState.updateOne({ _id: LINK_STATE, attempt }, { $set: patch });
}

/** Cancels any linking try in progress. */
export async function resetLinkState() {
  await WaLinkState.deleteOne({ _id: LINK_STATE });
}
