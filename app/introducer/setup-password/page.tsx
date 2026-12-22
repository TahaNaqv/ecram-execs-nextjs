import { setupIntroducerPassword } from "../actions";

export const instant = false;

export default async function SetupPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5">
      <h1 className="font-display text-3xl text-[#000f4d]">Choose your password</h1>
      <p className="mt-2 text-sm text-[#556080]">Use at least 12 characters, with uppercase, lowercase, a number, and a symbol. Ecram Execs never sees this password.</p>
      {error ? <p className="mt-4 text-sm text-red-700">{error === "expired" ? "This setup link has expired. Ask Ecram Execs to send a new one." : "Enter the same password twice, and meet the password rules."}</p> : null}
      <form action={setupIntroducerPassword} className="mt-6 grid gap-4 rounded-2xl border border-[#d7dae2] bg-white p-5">
        <input type="hidden" name="token" value={token ?? ""} />
        <label className="grid gap-1 text-sm">Password<input name="password" type="password" minLength={12} required className="h-11 rounded-lg border border-[#d7dae2] px-3" /></label>
        <label className="grid gap-1 text-sm">Confirm password<input name="confirm" type="password" minLength={12} required className="h-11 rounded-lg border border-[#d7dae2] px-3" /></label>
        <button className="h-11 rounded-lg bg-[#000f4d] text-sm font-medium text-white">Save password</button>
      </form>
    </main>
  );
}
