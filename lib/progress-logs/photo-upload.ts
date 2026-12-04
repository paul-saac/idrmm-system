"use client";
import { createClient } from "@/lib/supabase/client";
import { isLogPhotoImage, type ProgressPhoto } from "./evidence";

export async function uploadProgressPhotos(projectId: number, files: File[]) {
 const client = createClient();
 const {data:{user},error} = await client.auth.getUser();
 if (error || !user) throw new Error("Sign in again before uploading photos.");
 const uploaded: ProgressPhoto[] = [];
 try {
  for (const file of files) {
   if (!(await isLogPhotoImage(file))) throw new Error("Choose valid JPG, PNG, or WebP photos up to 5 MB each.");
   const path = `${projectId}/${user.id}/${crypto.randomUUID()}`;
   const {error} = await client.storage.from("progress-photos").upload(path,file,{contentType:file.type,upsert:false});
   if (error) throw new Error("Could not upload the photo. Please retry; check migration 0146 if this continues.");
   uploaded.push({path,name:file.name.slice(0,200),type:file.type,size:file.size});
  }
  return uploaded;
 } catch(error) {
  if (uploaded.length) await client.storage.from("progress-photos").remove(uploaded.map(photo=>photo.path));
  throw error;
 }
}
export async function discardUnattachedPhotos(photos: ProgressPhoto[]) {
 if (photos.length) await createClient().storage.from("progress-photos").remove(photos.map(photo=>photo.path));
}
