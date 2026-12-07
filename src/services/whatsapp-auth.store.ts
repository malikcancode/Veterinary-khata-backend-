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

/** Forgets the linked login completely. */
export async function clearSavedLogin() {
  await WaAuth.deleteMany({});
}
