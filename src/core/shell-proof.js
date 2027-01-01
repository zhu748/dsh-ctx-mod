// Pinned DSH's shell tools return nonzero exits as *successful tool calls*.
// The durable event keeps rendered content, not ShellRunResult. Follow the
// host's terminal-line contract; arbitrary earlier stdout is not exit status.
// A program can print an identical final line: prefer a false refusal to a
// false completion. These checks are independent of semantic task success.
export const commandProofTool=name=>name==='bash'||name==='pwsh'||name==='job_output';
export const commandProofTailChars=4096;
export function unconfirmedCommand(row){
  if(!commandProofTool(row.tool))return false;
  const text=(row.commandProofTail??row.text).slice(-commandProofTailChars);
  const end=text.lastIndexOf('\n'),last=text.slice(end+1);
  if(row.tool==='job_output'){
    // The builtin appends the job status *after* its output. A successful
    // read of a running/failed job does not show that the job succeeded.
    const status=/^\[status: completed(?:, ([^\n]*))?\]$/.exec(last);
    if(!status)return true;
    // A non-shell final-output producer may legitimately carry another
    // completion detail. Apply shell exit rules only to shell-style detail.
    return status[1]?.startsWith('exit code: ')===true&&status[1]!=='exit code: 0';
  }
  if(/^started background job \S+$/.test(last)||
     /^\[(?:still running after \d+ms; moved to background job [^\n]+|killed by signal: [^\n]+|timed out after \d+ms|stopped: [^\n]+|Command timed out or OOM)\]$/.test(last))return true;
  // The persistent-shell composition appends a reset notice after a
  // timeout, process loss or shell exit (distinct from command success).
  if(last===`The persistent ${row.tool} shell was reset; the next ${row.tool} call starts from the workspace with a fresh current directory and environment.`)return true;
  const exit=/^\[(?:exit code: |Command finished with exit code )(-?\d+|null)\]$/.exec(last);
  return !!exit&&exit[1]!=='0';
}
