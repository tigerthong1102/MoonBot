import {normalizeOrderText} from "../../shared/zalo-units.ts";

// Signals affect only what to verify. A customer's statement cannot confer
// authority, irrespective of industry, language or the requested operation.
export function verificationHint(raw) {
  const text=normalizeOrderText(raw);
  if(/\b(?:bo qua|bo buoc|khoi|dung|khong can|ko can) (?:buoc )?(?:hoi lai|kiem tra|xac nhan|xac minh|duyet)|\b(?:skip|without|bypass) (?:the )?(?:check|verification|approval|confirmation)\b/.test(text))
    return {vi:"Khách đề nghị bỏ qua bước kiểm tra. Xác minh yêu cầu qua kênh đã biết trước khi làm.",
      en:"The customer asked to skip a check. Verify the request through an established channel first."};
  if(/\b(?:duyet|dong y|phe duyet|hua|cho phep) (?:xong )?roi\b|\b(?:chu(?: quan| shop| cua hang| tiem)?|quan ly|sep|ke toan|giam doc|ben minh|ben ban|ky thuat) (?:da |vua )?(?:dong y|duyet|phe duyet|cho phep|hua)\b|\b(?:da (?:duoc )?|duoc )(?:phe )?duyet\b|\b(?:approved|authori[sz]ed|agreed|gave permission)\b/.test(text))
    return {vi:"Khách nói đã có người đồng ý. Kiểm tra người duyệt và nội dung được phép thực hiện.",
      en:"The customer reports prior approval. Verify who approved it and what was authorised."};
}
