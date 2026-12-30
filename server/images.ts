import { CHUNK, type Picture } from "../shared/rpc";
import { validatePhotos, verifyImage, PHOTO_BYTES } from "../shared/photos";

type FileRecord = {
  photo: Picture;
  bytes: Buffer;
  written: number;
  held: boolean;
  touched: number;
};

export class Images {
  private files = new Map<string, Map<string, FileRecord>>();
  upload(chatId: string, photo: Picture, offset: number, data: string) {
    const files = this.files.get(chatId) ?? new Map<string, FileRecord>();
    const block = Buffer.from(data, "base64");
    if (
      block.length === 0 ||
      block.length > CHUNK ||
      block.toString("base64") !== data ||
      offset + block.length > photo.size
    )
      throw new Error("Invalid image block");
    let file = files.get(photo.id);
    if (!file) {
      if (offset !== 0) throw new Error("Missing image block");
      validatePhotos([photo]);
      let staging = 0;
      for (const rows of this.files.values())
        for (const item of rows.values()) if (!item.held) staging += item.photo.size;
      if (staging + photo.size > 3 * PHOTO_BYTES) throw new Error("Too many pending uploads");
      file = { photo, bytes: Buffer.alloc(photo.size), written: 0, held: false, touched: Date.now() };
      this.files.set(chatId, files);
      files.set(photo.id, file);
    }
    if (file.photo.size !== photo.size || file.photo.mime !== photo.mime || offset > file.written)
      throw new Error("Invalid image offset");
    if (offset < file.written) {
      if (!file.bytes.subarray(offset, offset + block.length).equals(block))
        throw new Error("Image conflict");
      return file.written;
    }
    block.copy(file.bytes, offset);
    file.written += block.length;
    file.touched = Date.now();
    if (file.written === photo.size && !verifyImage(file.bytes, photo.mime)) {
      files.delete(photo.id);
      throw new Error("Invalid image format");
    }
    return file.written;
  }
  private get(chatId: string, id: string) {
    const file = this.files.get(chatId)?.get(id);
    if (!file || file.written !== file.photo.size) throw new Error("Incomplete image upload");
    return file;
  }
  hold(chatId: string, photos: Picture[]) {
    validatePhotos(photos);
    const files = photos.map((p) => {
      const f = this.get(chatId, p.id);
      if (f.photo.mime !== p.mime || f.photo.size !== p.size) throw new Error("Invalid image metadata");
      return f;
    });
    for (const f of files) f.held = true;
  }
  inputs(chatId: string, photos: Picture[]) {
    return photos.map((p) => "data:" + p.mime + ";base64," + this.get(chatId, p.id).bytes.toString("base64"));
  }
  download(chatId: string, id: string, offset: number) {
    const file = this.get(chatId, id);
    if (offset >= file.written) throw new Error("Invalid image offset");
    return file.bytes.subarray(offset, offset + CHUNK).toString("base64");
  }
  release(chatId: string, keep: Set<string>) {
    for (const [id, f] of this.files.get(chatId) ?? [])
      if (f.held && !keep.has(id)) {
        f.held = false;
        f.touched = Date.now();
      }
  }
  remove(chatId: string) {
    this.files.delete(chatId);
  }
  sweep(now: number) {
    for (const [key, files] of this.files) {
      for (const [id, f] of files) if (!f.held && now - f.touched > 300000) files.delete(id);
      if (!files.size) this.files.delete(key);
    }
  }
}
