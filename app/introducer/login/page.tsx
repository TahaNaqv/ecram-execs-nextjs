import { loginIntroducer } from "../actions";

export const instant = false;

export default async function IntroducerLoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5">
      <p className="font-display text-xs tracking-[0.2em] text-[#000f4d]">ECRAM EXECS</p>
      <h1 className="mt-3 font-display text-3xl text-[#000f4d]">Introducer Portal</h1>
      <p className="mt-2 text-sm text-[#556080]">Sign in to review commission and self-billing invoices.</p>
      {error ? <p className="mt-4 text-sm text-red-700">Those sign-in details were not accepted.</p> : null}
      <form action={loginIntroducer} className="mt-6 grid gap-4 rounded-2xl border border-[#d7dae2] bg-white p-5">
        <label className="grid gap-1 text-sm">Email<input name="email" type="email" required className="h-11 rounded-lg border border-[#d7dae2] px-3" /></label>
        <label className="grid gap-1 text-sm">Password<input name="password" type="password" required className="h-11 rounded-lg border border-[#d7dae2] px-3" /></label>
        <button className="h-11 rounded-lg bg-[#000f4d] text-sm font-medium text-white">Sign in</button>
      </form>
    </main>
  );
}
