// Historical generator recovered from the original computation records.
// Build: g++ -O3 -fopenmp riemann_original_zero_generator.cpp -o zeros
// Run: OMP_NUM_THREADS=8 ./zeros > zeros.txt
// Numerical approximation; not rigorous interval certification.
#include <cmath>
#include <complex>
#include <vector>
#include <cstdio>
using namespace std;
const double pi=acos(-1.0); double L[6000], A[6000];
double theta(double t){return t/2*log(t/(2*pi))-t/2-pi/8+1/(48*t)+7/(5760*t*t*t)+31/(80640*pow(t,5));}
double rough(double t){ double r=sqrt(t/(2*pi));int n=(int)r;double p=r-n;double z=0,th=theta(t);for(int j=1;j<=n;j++)z+=A[j]*cos(th-t*L[j]);double den=cos(2*pi*p);double c=abs(den)<1e-7?0.5:cos(2*pi*(p*p-p-1./16))/den;return 2*z+((n%2)?1:-1)*c/sqrt(r);}
double exact(double t){int n=(int)(t/3)+40; double th=theta(t), z=0;for(int j=1;j<n;j++)z+=A[j]*cos(th-t*L[j]);complex<double> s(.5,t), w=polar(A[n],th-t*L[n]);complex<double> q=double(n)/(s-1.)+.5;
const double b[]={1./12,-1./720,1./30240,-1./1209600,1./47900160,-691./1307674368000,1./74724249600,-3617./10670622842880000,43867./5109094217170944000.,-174611./802857662698291200000.,77683./14101100039391805440000.,-236364091./1693824136731743669452800000.};
complex<double> p=s/double(n);for(int k=0;k<12;k++){q+=b[k]*p;p*=((s+double(2*k+1))/double(n))*((s+double(2*k+2))/double(n));}return z+real(w*q);}
int main(){for(int j=1;j<6000;j++){L[j]=log(j);A[j]=1/sqrt(j);}double hi=14.134725141734695*1000; double step=.01; vector<double> rr; double a=10, fa=rough(a);for(double b=a+step;b<=hi+.2;b+=step){double fb=rough(b);if(fa*fb<0){double lo=a,h=b,fl=fa;for(int j=0;j<24;j++){double m=(lo+h)/2,f=rough(m);if(f*fl>0){lo=m;fl=f;}else h=m;}rr.push_back((lo+h)/2);}a=b;fa=fb;}fprintf(stderr,"rough count %zu last %.9f cutoff %.9f\n",rr.size(),rr.back(),hi);
vector<double> out(rr.size());
#pragma omp parallel for schedule(dynamic)
for(size_t i=0;i<rr.size();i++){double x=rr[i];double f=exact(x);for(int j=0;j<4;j++){double d=(exact(x+.0001)-exact(x-.0001))/.0002;double dx=f/d;if(abs(dx)>.15)break;x-=dx;f=exact(x);if(abs(dx)<1e-10)break;}out[i]=x;}
for(size_t i=0;i<out.size();i++)printf("%.12f\n",out[i]);}
