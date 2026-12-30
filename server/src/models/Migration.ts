import mongoose, { Schema } from 'mongoose';

export interface IMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt: Date;
}

const migrationSchema = new Schema<IMigration>(
  {
    version: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    checksum: { type: String, required: true, trim: true },
    appliedAt: { type: Date, required: true, default: () => new Date() },
  },
  { timestamps: false, collection: 'migrations' },
);

export const Migration = mongoose.model<IMigration>('Migration', migrationSchema);
