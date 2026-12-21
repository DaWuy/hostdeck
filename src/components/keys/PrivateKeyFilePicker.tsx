import React, { useRef } from "react";
import { Loader2, Upload } from "lucide-react";
import { extractErrorMessage } from "../../lib/format";

interface Props {
  lang: "vi" | "en";
  reading: boolean;
  disabled?: boolean;
  onReadingChange: (reading: boolean) => void;
  onLoaded: (content: string, filename: string) => void;
  onError: (message: string | null) => void;
}

export const PrivateKeyFilePicker: React.FC<Props> = ({
  lang, reading, disabled, onReadingChange, onLoaded, onError,
}) => {
  const input = useRef<HTMLInputElement>(null);
  const load = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    onError(null);
    onReadingChange(true);
    try {
      if (file.size > 1024 * 1024) {
        throw new Error(lang === "vi" ? "File khóa phải nhỏ hơn hoặc bằng 1 MB." : "Key file must be 1 MB or smaller.");
      }
      const content = (await file.text()).replace(/^\uFEFF/, "").trim();
      if (!/^PuTTY-User-Key-File-[23]:/.test(content) &&
          !/^-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----/.test(content)) {
        throw new Error(lang === "vi"
          ? "Hãy chọn file private key OpenSSH, PEM hoặc PuTTY (.ppk phiên bản 2/3), không phải public key."
          : "Select an OpenSSH, PEM or PuTTY (.ppk version 2/3) private key file, rather than a public key.");
      }
      onLoaded(content, file.name);
    } catch (err) {
      onError(extractErrorMessage(err));
    } finally {
      onReadingChange(false);
    }
  };

  return (
    <div>
      <input ref={input} type="file" className="hidden"
        aria-label={lang === "vi" ? "Chọn file private key" : "Choose private key file"}
        onChange={(e) => void load(e)} />
      <button type="button" disabled={reading || disabled} onClick={() => input.current?.click()}
        className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 text-sm text-foreground hover:bg-surface-hover disabled:opacity-50">
        {reading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
        {lang === "vi" ? "Chọn file private key" : "Choose private key file"}
      </button>
      <p className="mt-1.5 text-xs text-muted">
        {lang === "vi"
          ? "Chọn file OpenSSH / PEM hoặc PuTTY (.ppk phiên bản 2/3). Nhập passphrase bên dưới nếu khóa có mật khẩu."
          : "Choose an OpenSSH / PEM or PuTTY (.ppk version 2/3) file. Enter the passphrase below if the key is encrypted."}
      </p>
    </div>
  );
};
