param([ValidateSet('www.microsoft.com', 'example.com')][string]$CommonName = 'www.microsoft.com')
$ErrorActionPreference = 'Stop'
# Ephemeral fixture key/certificate only. No Windows certificate store is opened.
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$cert = $null
try {
    $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        ('CN=' + $CommonName), $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $san.AddDnsName($CommonName)
    $request.CertificateExtensions.Add($san.Build())
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
    $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddHours(1))
    @{ cert = $cert.ExportCertificatePem(); key = $rsa.ExportPkcs8PrivateKeyPem() } | ConvertTo-Json -Compress
} finally {
    if ($cert) { $cert.Dispose() }
    $rsa.Dispose()
}
