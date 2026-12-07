import Image from "next/image";

export default function BrandMark({ size = 36, className }) {
  return <Image src="/favicon.svg" alt="" width={size} height={size} className={className} unoptimized />;
}
