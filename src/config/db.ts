import mongoose from "mongoose";

export async function connectDb(uri: string): Promise<void> {
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri);
  const { host, name } = mongoose.connection;
  console.log(`MongoDB connected at ${host}/${name}`);
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
