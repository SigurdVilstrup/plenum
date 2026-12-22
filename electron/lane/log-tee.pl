#!/usr/bin/perl
# macOS log tee (log-tee.mjs elsewhere): release builds can't run Plenum as Node, and this keeps a
# Node process (and the secrets key's process) out of every lane. Same output as log-tee.mjs.
#
# Usage: PLENUM_TEE_REDACT=<pairs> /usr/bin/perl log-tee.pl <logPath> <shell-command>
# PLENUM_TEE_REDACT: lines of "<hex variant>\t<NAME>", longest first (redact.mjs redactionPairs).
# Each line of stdout+stderr is appended as "HH:MM:SS <line>" with variants shown as [secret:NAME].
use strict;
use warnings;
use POSIX ();
use IO::Select;

my ($log_path, $command) = @ARGV;
if (!defined $log_path || !defined $command || $command eq '') {
  print STDERR "usage: log-tee <logPath> <shell-command>\n";
  exit 2;
}

my (%name_of, @variants);
for my $pair (split /\n/, delete($ENV{PLENUM_TEE_REDACT}) // '') {
  my ($hex, $name) = split /\t/, $pair, 2;
  next unless defined $name && length $hex;
  my $v = pack 'H*', $hex;
  next if exists $name_of{$v};
  $name_of{$v} = $name;
  push @variants, $v;
}
my $secret_re = @variants ? join('|', map { quotemeta } @variants) : undef;
$secret_re = qr/$secret_re/ if defined $secret_re;

sub stamp { POSIX::strftime('%H:%M:%S', localtime) }

sub redact {
  my ($line) = @_;
  $line =~ s/($secret_re)/[secret:$name_of{$1}]/g if defined $secret_re;
  $line =~ s/(authorization"?\s*:\s*"?(?:basic|bearer)\s+)(?!\[secret)[^\s"']+/$1\[secret]/gi;
  return $line;
}

open(my $out, '>>', $log_path) or do { print STDERR "log-tee: $log_path: $!\n"; exit 1 };
select((select($out), $| = 1)[0]);

pipe(my $r, my $w) or do { print $out stamp() . " [plenum] pipe: $!\n"; exit 1 };
my $pid = fork();
if (!defined $pid) { print $out stamp() . " [plenum] fork: $!\n"; exit 1 }
if ($pid == 0) {
  close $r;
  open(STDOUT, '>&', $w) or POSIX::_exit(127);
  open(STDERR, '>&', $w) or POSIX::_exit(127);
  close $w;
  exec('/bin/sh', '-c', $command) or do { print STDERR "[plenum] /bin/sh: $!\n"; POSIX::_exit(127) };
}
close $w;

# Like log-tee.mjs: done when the shell exits, not when every background child closes the pipe.
my $sel = IO::Select->new($r);
my ($buf, $status, $eof) = ('', undef, 0);
sub emit_lines { while ($buf =~ s/^([^\n]*)\n//) { print $out stamp() . ' ' . redact($1) . "\n" } }
while (!$eof) {
  if ($sel->can_read(defined $status ? 0 : 0.2)) {
    my $n = sysread($r, $buf, 65536, length $buf);
    $eof = 1 if !$n;
    emit_lines();
  } elsif (defined $status) {
    last;
  }
  if (!defined $status && waitpid($pid, POSIX::WNOHANG()) == $pid) { $status = $? }
}
print $out stamp() . ' ' . redact($buf) . "\n" if length $buf;
if (!defined $status) { waitpid($pid, 0); $status = $? }
exit(($status & 127) ? 1 : ($status >> 8));
